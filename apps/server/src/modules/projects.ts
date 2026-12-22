/** Projects and their repositories (PLAN 5.2). */
import { permissions, visible } from '../auth/access.ts';
import type { FastifyPluginAsync } from 'fastify';
import { sqliteProjectData } from '@werkbank/db/project-data';
import { projectCreateSchema, type Project } from '@werkbank/shared';
import { actorOf, assertOwnerChange } from '../auth/guard.ts';
import { z } from 'zod';
import { cardRef, apiCards, findProject, sortFor } from '../board/common.ts';
import {
  positionSchema,
  projectListQuerySchema,
  projectPatchSchema,
  repoCreateSchema,
  repoUpdateSchema,
  toArchived,
} from '../board/schemas.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { runService } from '../runs/service.ts';

/** The part of the project defaults an API token may not change. */
const guarded = (defaults: Project['defaults']) => [
  defaults.test_command || null,
  defaults.setup_command || null,
  defaults.approval_level ?? null,
  defaults.require_pr_checks !== false,
  defaults.independent_approval === true,
  defaults.strict_budget === true,
  defaults.daily_budget_micros ?? null,
  defaults.budget_timezone ?? null,
  defaults.execution_profile ?? 'trusted',
  defaults.untrusted_code === true,
];

type Id = { Params: { id: string } };
type RepoId = { Params: { id: string; repoId: string } };

const slugTaken = () =>
  new AppError(409, 'board.slug_taken', 'Dieses Kürzel wird schon verwendet.');

const projects: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const { repos, events } = ctx;
  const projectData = sqliteProjectData(ctx.db);

  const publish = (type: string, project_id: string, data: unknown) =>
    events.publish({ type, project_id, data });
  const publishProject = (type: string, project: Project) => publish(type, project.id, { project });

  const details = (project: Project) => ({
    project,
    columns: repos.columns.listByProject(project.id),
    repos: repos.projectRepos.listByProject(project.id),
  });

  app.get('/api/projects', async (request) => {
    const archived = toArchived(parse(projectListQuerySchema, request.query).archived);
    const projects = await projectData.listSorted();
    const counts = repos.cards.countByRole();
    return {
      projects: projects
        .filter(
          (p) =>
            visible(ctx, request.auth, p.id) && (archived === undefined || p.archived === archived),
        )
        .map((p) => ({
          ...p,
          ...permissions(ctx, request.auth, p.id),
          card_counts: Object.fromEntries(
            counts.filter((c) => c.project_id === p.id).map((c) => [c.role, c.count]),
          ),
        })),
    };
  });

  app.post('/api/projects', async (request, reply) => {
    const input = parse(projectCreateSchema, request.body);
    if (ctx.config.team && input.defaults?.independent_approval === undefined) {
      input.defaults = { ...input.defaults, independent_approval: true };
    }
    assertOwnerChange(request, guarded({}), guarded(input.defaults));
    const project = await projectData.createWithBoard(input, actorOf(request));
    if (!project) throw slugTaken();
    publishProject('project.created', project);
    return reply.status(201).send(details(project));
  });

  app.get<Id>('/api/projects/:id', async (request) => details(findProject(ctx, request.params.id)));

  /** Everything the board page needs in one request. */
  app.get<Id>('/api/projects/:id/board', async (request) => {
    const project = findProject(ctx, request.params.id);
    const { view, offset, limit } = parse(
      z.object({
        view: z.literal('compact').optional(),
        limit: z.coerce.number().int().min(1).max(1000).default(500),
        offset: z.coerce.number().int().min(0).max(1e8).default(0),
      }),
      request.query,
    );
    if (view === 'compact') {
      const rows = repos.cards.board(project.id, offset, limit + 1);
      return {
        ...permissions(ctx, request.auth, project.id),
        ...details(project),
        cards: rows.slice(0, limit).map((row) => ({
          ...row,
          project_id: project.id,
          ref: cardRef(project, row),
          schedule: !!row.schedule,
        })),
        next: rows.length > limit ? offset + limit : null,
      };
    }
    const cards = repos.cards.search({ project_id: project.id, archived: false });
    return {
      ...permissions(ctx, request.auth, project.id),
      ...details(project),
      cards: apiCards(ctx, cards),
    };
  });

  app.patch<Id>('/api/projects/:id', async (request) => {
    const patch = parse(projectPatchSchema, request.body);
    const project = findProject(ctx, request.params.id);
    if (patch.defaults) {
      assertOwnerChange(request, guarded(project.defaults), guarded(patch.defaults));
    }
    if (patch.slug && patch.slug !== project.slug && repos.projects.findBySlug(patch.slug)) {
      throw slugTaken();
    }
    if (Object.keys(patch).length === 0) return { project };
    const updated = repos.projects.update(project.id, patch as Partial<Project>)!;
    if (
      (project.defaults.require_pr_checks !== false) !==
      (updated.defaults.require_pr_checks !== false)
    ) {
      repos.auditLog.create({
        actor: actorOf(request),
        action: 'project.check_policy_changed',
        target: project.id,
        details: { required: updated.defaults.require_pr_checks !== false },
      });
    }
    if (!!project.defaults.independent_approval !== !!updated.defaults.independent_approval) {
      repos.auditLog.create({
        actor: actorOf(request),
        action: 'project.approval_policy_changed',
        target: project.id,
        details: { independent: !!updated.defaults.independent_approval },
      });
    }
    if (
      (project.defaults.execution_profile ?? 'trusted') !==
        (updated.defaults.execution_profile ?? 'trusted') ||
      !!project.defaults.untrusted_code !== !!updated.defaults.untrusted_code
    ) {
      repos.auditLog.create({
        actor: actorOf(request),
        action: 'project.execution_policy_changed',
        target: project.id,
        details: {
          profile: updated.defaults.execution_profile ?? 'trusted',
          untrusted_code: updated.defaults.untrusted_code === true,
        },
      });
      runService(ctx).executionPolicyChanged(project.id);
    }
    publishProject('project.updated', updated);
    return { project: updated };
  });

  app.post<Id>('/api/projects/:id/move', async (request) => {
    const position = parse(positionSchema, request.body);
    const project = findProject(ctx, request.params.id);
    const siblings = repos.projects.listSorted().filter((p) => p.id !== project.id);
    const updated = repos.projects.update(project.id, { sort: sortFor(siblings, position) })!;
    publishProject('project.updated', updated);
    return { project: updated };
  });

  // Removes all cards, comments and runs: only for archived projects and never with an API token.
  app.delete<Id>('/api/projects/:id', { config: { sessionOnly: true } }, async (request, reply) => {
    const project = findProject(ctx, request.params.id);
    if (!project.archived) {
      throw new AppError(409, 'board.project_not_archived', 'Archiviere das Projekt zuerst.');
    }
    const bound = repos.apiTokens.list().filter((t) => t.project_id === project.id);
    repos.projects.delete(project.id);
    for (const token of bound) ctx.live.revoke('token', token.id);
    repos.auditLog.create({
      actor: actorOf(request),
      action: 'project.deleted',
      target: project.id,
    });
    publish('project.deleted', project.id, { id: project.id });
    return reply.status(204).send();
  });

  const findRepo = (projectId: string, repoId: string) => {
    const repo = repos.projectRepos.get(repoId);
    if (!repo || repo.project_id !== projectId) throw notFound();
    return repo;
  };

  const checkConnection = (id: string | null | undefined) => {
    if (id && !repos.connections.get(id)) {
      throw new AppError(400, 'board.unknown_connection', 'Diese Verbindung gibt es nicht.');
    }
  };

  /** A project with repositories has exactly one primary one. */
  const keepOnePrimary = (projectId: string, preferred?: string) => {
    const all = repos.projectRepos.listByProject(projectId);
    const primary = all.find((r) => r.id === preferred) ?? all.find((r) => r.primary) ?? all.at(0);
    for (const repo of all) {
      const wanted = repo.id === primary?.id;
      if (repo.primary !== wanted) repos.projectRepos.update(repo.id, { primary: wanted });
    }
  };

  app.get<Id>('/api/projects/:id/repos', async (request) => ({
    repos: repos.projectRepos.listByProject(findProject(ctx, request.params.id).id),
  }));

  // Where code goes, which token is used, which folder is read: only the logged-in owner.
  const owner = { config: { ownerOnly: true } };

  app.post<Id>('/api/projects/:id/repos', owner, async (request, reply) => {
    const input = parse(repoCreateSchema, request.body);
    const project = findProject(ctx, request.params.id);
    checkConnection(input.connection_id);
    const duplicate = repos.projectRepos
      .listByProject(project.id)
      .some(
        (r) => r.provider === input.provider && r.owner === input.owner && r.name === input.name,
      );
    if (duplicate) {
      throw new AppError(409, 'board.repo_exists', 'Dieses Repo ist schon verknüpft.');
    }
    const { id } = repos.projectRepos.create({ ...input, project_id: project.id });
    keepOnePrimary(project.id, input.primary ? id : undefined);
    const repo = repos.projectRepos.get(id)!;
    publish('project.updated', project.id, { project });
    return reply.status(201).send({ repo });
  });

  app.patch<RepoId>('/api/projects/:id/repos/:repoId', owner, async (request) => {
    const patch = parse(repoUpdateSchema, request.body);
    const project = findProject(ctx, request.params.id);
    const { id } = findRepo(project.id, request.params.repoId);
    checkConnection(patch.connection_id);
    if (Object.keys(patch).length > 0) {
      repos.projectRepos.update(id, patch as Parameters<typeof repos.projectRepos.update>[1]);
      keepOnePrimary(project.id, patch.primary ? id : undefined);
      publish('project.updated', project.id, { project });
    }
    return { repo: repos.projectRepos.get(id) };
  });

  app.delete<RepoId>('/api/projects/:id/repos/:repoId', owner, async (request, reply) => {
    const project = findProject(ctx, request.params.id);
    repos.projectRepos.delete(findRepo(project.id, request.params.repoId).id);
    keepOnePrimary(project.id);
    publish('project.updated', project.id, { project });
    return reply.status(204).send();
  });
};

export default projects;
