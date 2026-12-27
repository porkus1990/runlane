import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { createGithubProvider } from '@runlane/providers';
import { actorOf } from '../auth/guard.ts';
import { apiCard, findProject } from '../board/common.ts';
import { AppError, notFound, parse } from '../errors.ts';
import {
  appSelection,
  connectGithubApp,
  githubAppProviderFetch,
  githubAppToken,
  listGithubApps,
  refreshGithubApp,
  selectGithubRepo,
} from '../git/github-app.ts';
import { exchangeGitGrant, RUNNER_GIT_PATH } from '../git/runner-grant.ts';
import { issueSyncService } from '../issues/service.ts';
import { reconcileProject } from '../sync/git-issues-link.ts';

const owner = {
  ownerOnly: true,
  sessionOnly: true,
  rateLimit: { max: 30, timeWindow: '1 minute' },
};
const id = z.number().int().positive();
const installer = z.strictObject({
  app_id: id,
  installation_id: id,
  private_key: z.string().trim().min(64).max(8192),
});
const selection = z.strictObject({ repository_id: id, allowed: z.boolean() });
const repositoryInput = z.strictObject({ project_id: z.string().min(1), repository_id: id });
type ConnectionPath = { Params: { id: string } };

const githubApps: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.get('/api/github-apps', { config: owner }, async () => ({
    installations: listGithubApps(ctx),
  }));
  app.post('/api/github-apps', { config: owner }, async (request, reply) => {
    const installation = await connectGithubApp(
      ctx,
      parse(installer, request.body),
      actorOf(request),
    );
    return reply.status(201).send({ installation });
  });
  app.post<ConnectionPath>('/api/github-apps/:id/refresh', { config: owner }, async (request) => ({
    installation: await refreshGithubApp(ctx, request.params.id, actorOf(request)),
  }));
  app.put<ConnectionPath>(
    '/api/github-apps/:id/repositories',
    { config: owner },
    async (request) => {
      const { repository_id, allowed } = parse(selection, request.body);
      return {
        installation: selectGithubRepo(
          ctx,
          request.params.id,
          repository_id,
          allowed,
          actorOf(request),
        ),
      };
    },
  );

  function resolveRepository(connectionId: string, input: unknown) {
    const { project_id, repository_id } = parse(repositoryInput, input);
    const project = findProject(ctx, project_id);
    if (project.archived) throw notFound();
    const installation = listGithubApps(ctx).find((row) => row.id === connectionId);
    const selected = installation?.repositories.find((repo) => repo.id === repository_id);
    if (!selected) throw notFound();
    const { repository } = appSelection(ctx, connectionId, selected);
    const projectRepos = ctx.repos.projectRepos.listByProject(project.id);
    const existing = projectRepos.find(
      (repo) =>
        repo.provider === 'github' &&
        repo.owner.toLowerCase() === repository.owner.toLowerCase() &&
        repo.name.toLowerCase() === repository.name.toLowerCase(),
    );
    return { project, repository, existing };
  }

  app.post<ConnectionPath>('/api/github-apps/:id/bind', { config: owner }, async (request) => {
    const connection_id = request.params.id;
    const { project, repository, existing } = resolveRepository(connection_id, request.body);
    await githubAppToken(
      ctx,
      connection_id,
      repository,
      { actor: actorOf(request), purpose: 'github-app.bind' },
      'metadata',
    );
    return ctx.db.transaction(() => {
      const projectRepos = ctx.repos.projectRepos.listByProject(project.id);
      const current = projectRepos.find(
        (repo) =>
          repo.provider === 'github' &&
          repo.name.toLowerCase() === repository.name.toLowerCase() &&
          repo.owner.toLowerCase() === repository.owner.toLowerCase(),
      );
      if (current?.id !== existing?.id || ctx.repos.projects.get(project.id)?.archived !== false)
        throw new AppError(
          409,
          'github-app.project_changed',
          'Das Projekt wurde geändert. Bitte erneut versuchen.',
        );
      const attached = current
        ? ctx.repos.projectRepos.update(current.id, { connection_id })!
        : ctx.repos.projectRepos.create({
            project_id: project.id,
            connection_id,
            provider: 'github',
            owner: repository.owner,
            name: repository.name,
            default_branch: repository.default_branch,
            primary: projectRepos.length === 0,
          });
      ctx.repos.auditLog.create({
        actor: actorOf(request),
        action: 'github-app.repository_bound',
        target: attached.id,
        details: { connection_id, repository_id: repository.id, project_id: project.id },
      });
      ctx.events.publish({ type: 'project.updated', project_id: project.id, data: { project } });
      return { repo: attached };
    });
  });

  async function issues(connectionId: string, input: unknown, actor: string) {
    const target = resolveRepository(connectionId, input);
    const { repository: repo, existing } = target;
    if (existing?.connection_id !== connectionId)
      throw new AppError(
        409,
        'github-app.not_bound',
        'Zuerst das Repository mit dem Projekt verknüpfen.',
      );
    const token = await githubAppToken(
      ctx,
      connectionId,
      repo,
      { actor, purpose: 'git.issues.read' },
      'read',
    );
    const provider = createGithubProvider({
      token,
      fetcher: githubAppProviderFetch(ctx, connectionId, repo),
    });
    const issues = await provider.listIssues(repo);
    if (
      ctx.repos.projectRepos.get(existing.id)?.connection_id !== connectionId ||
      ctx.repos.projects.get(target.project.id)?.archived !== false
    )
      throw new AppError(
        409,
        'github-app.project_changed',
        'Das Projekt wurde geändert. Bitte erneut versuchen.',
      );
    appSelection(ctx, connectionId, repo);
    return { ...target, issues };
  }

  app.get<ConnectionPath>('/api/github-apps/:id/issues', { config: owner }, async (request) => {
    const query = parse(
      repositoryInput.extend({ repository_id: z.coerce.number().int().positive() }),
      request.query,
    );
    const found = await issues(request.params.id, query, actorOf(request));
    return { issues: found.issues.map(({ number, title, url }) => ({ number, title, url })) };
  });
  app.post<ConnectionPath>(
    '/api/github-apps/:id/issues',
    { config: owner },
    async (request, reply) => {
      const { issue_number, ...input } = parse(
        repositoryInput.extend({ issue_number: id }),
        request.body,
      );
      const found = await issues(request.params.id, input, actorOf(request));
      const issue = found.issues.find(({ number }) => number === issue_number);
      if (!issue) throw notFound();
      const outcome = issueSyncService(ctx).importSelected(
        found.project,
        found.existing!,
        issue,
        actorOf(request),
      );
      // The engine takes the card over, so the next pull does not create a second one.
      if (ctx.config.issueSyncEngine) reconcileProject(ctx, found.project);
      return reply
        .status(outcome.created ? 201 : 200)
        .send({ card: apiCard(found.project, outcome.card) });
    },
  );

  app.post(
    RUNNER_GIT_PATH,
    { config: { public: true, rateLimit: { max: 100, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const header = request.headers.authorization;
      const grant = header?.startsWith('Bearer ') ? header.slice(7) : '';
      const { capability } = parse(
        z.strictObject({ capability: z.enum(['fetch', 'inspect', 'push', 'pull']) }),
        request.body,
      );
      const token = await exchangeGitGrant(ctx, grant, capability);
      reply.header('Cache-Control', 'no-store');
      return { token };
    },
  );
};

export default githubApps;
