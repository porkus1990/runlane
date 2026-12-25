/** Projects and their repositories (PLAN 5.2). */
import { permissions, projectFor, visible } from '../auth/access.ts';
import type { FastifyPluginAsync } from 'fastify';
import { sqliteProjectData } from '@runlane/db/project-data';
import {
  isFinalStatus,
  projectCreateSchema,
  projectLimitsSchema,
  runStatusSchema,
  type Project,
} from '@runlane/shared';
import { actorOf, assertOwnerChange, type Auth } from '../auth/guard.ts';
import { cardRef, apiCards, findProject, sortFor } from '../board/common.ts';
import { dropMissedTimes } from '../board/cards.ts';
import { localPathWarning } from '../board/repo-path.ts';
import {
  positionSchema,
  projectListQuerySchema,
  projectPatchSchema,
  repoCheckSchema,
  repoCreateSchema,
  repoUpdateSchema,
  toArchived,
} from '../board/schemas.ts';
import { z } from 'zod';
import { AppError, notFound, parse } from '../errors.ts';
import { runnerHub } from '../runners/hub.ts';
import { runService } from '../runs/service.ts';
import { deleteProject } from '../privacy/projects.ts';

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

  const details = (project: Project, auth: Auth | null) => ({
    project: projectFor(ctx, auth, project),
    columns: repos.columns.listByProject(project.id),
    repos: repos.projectRepos.listByProject(project.id),
  });

  /** Queued, working or waiting for a person: a run that archiving would strand. */
  const hasOpenRun = (projectId: string) =>
    repos.runs
      .listByStatus(runStatusSchema.options.filter((status) => !isFinalStatus(status)))
      .some((run) => repos.cards.get(run.card_id)?.project_id === projectId);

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
        .map((p) => projectFor(ctx, request.auth, p))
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
    // The plugin release changes only through its own owner route.
    delete input.defaults?.plugin_grant;
    if (ctx.config.team && input.defaults?.independent_approval === undefined) {
      input.defaults = { ...input.defaults, independent_approval: true };
    }
    assertOwnerChange(request, guarded({}), guarded(input.defaults));
    const project = await projectData.createWithBoard(input, actorOf(request));
    if (!project) throw slugTaken();
    publishProject('project.created', project);
    return reply.status(201).send(details(project, request.auth));
  });

  app.get<Id>('/api/projects/:id', async (request) =>
    details(findProject(ctx, request.params.id), request.auth),
  );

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
        ...details(project, request.auth),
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
      ...details(project, request.auth),
      cards: apiCards(ctx, cards),
    };
  });

  app.patch<Id>('/api/projects/:id', async (request) => {
    const patch = parse(projectPatchSchema, request.body);
    const project = findProject(ctx, request.params.id);
    if (patch.defaults) {
      // A caller who is not shown the commands cannot erase them by sending the rest back.
      if (!permissions(ctx, request.auth, project.id).permissions.manage) {
        for (const key of ['test_command', 'setup_command'] as const) {
          if (!(key in patch.defaults) && project.defaults[key] !== undefined) {
            patch.defaults[key] = project.defaults[key];
          }
        }
      }
      assertOwnerChange(request, guarded(project.defaults), guarded(patch.defaults));
      // The bounds change through `PUT .../limits`; a form that does not know them keeps them.
      if (!('limits' in patch.defaults) && project.defaults.limits) {
        patch.defaults.limits = project.defaults.limits;
      }
      // Same for the plugin release of the owner.
      if (project.defaults.plugin_grant === undefined) delete patch.defaults.plugin_grant;
      else patch.defaults.plugin_grant = project.defaults.plugin_grant;
      // Four eyes changes only through its own route (HS-12), by a session of lead or owner.
      if (project.defaults.four_eyes === undefined) delete patch.defaults.four_eyes;
      else patch.defaults.four_eyes = project.defaults.four_eyes;
    }
    if (patch.slug && patch.slug !== project.slug && repos.projects.findBySlug(patch.slug)) {
      throw slugTaken();
    }
    if (patch.archived && !project.archived && hasOpenRun(project.id)) {
      throw new AppError(
        409,
        'board.project_busy',
        'In diesem Projekt läuft oder wartet noch ein Lauf. Beende ihn vor dem Archivieren.',
      );
    }
    if (Object.keys(patch).length === 0) return { project: projectFor(ctx, request.auth, project) };
    const updated = repos.projects.update(project.id, patch as Partial<Project>)!;
    if (project.archived && !updated.archived) {
      dropMissedTimes(ctx, project.id, actorOf(request));
    }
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
    // A raised limit lets queued runs start right away.
    if (project.defaults.max_parallel_runs !== updated.defaults.max_parallel_runs) {
      events.defer(() => runnerHub(ctx).wake());
    }
    publishProject('project.updated', updated);
    return { project: projectFor(ctx, request.auth, updated) };
  });

  /**
   * Upper bounds for the card settings of developers (HS-5). Lead and owner set them; this narrow
   * route exists so that the lead does not need the broader project settings route. The whole
   * object is replaced; an empty object removes the bounds.
   */
  app.put<Id>('/api/projects/:id/limits', async (request) => {
    const limits = parse(projectLimitsSchema.strict(), request.body);
    const project = findProject(ctx, request.params.id);
    const { limits: _old, ...rest } = project.defaults;
    const defaults = Object.keys(limits).length > 0 ? { ...rest, limits } : rest;
    const updated = repos.projects.update(project.id, { defaults })!;
    repos.auditLog.create({
      actor: actorOf(request),
      action: 'project.limits_updated',
      target: project.id,
      details: { limits },
    });
    publishProject('project.updated', updated);
    return { project: projectFor(ctx, request.auth, updated) };
  });

  /** Four-eyes switch (HS-12): lead and owner, browser session only; the change is audited. */
  app.put<Id>('/api/projects/:id/four-eyes', { config: { sessionOnly: true } }, async (request) => {
    const { enabled } = parse(z.strictObject({ enabled: z.boolean() }), request.body);
    const project = findProject(ctx, request.params.id);
    const { four_eyes: _old, ...rest } = project.defaults;
    const updated = repos.projects.update(project.id, {
      defaults: enabled ? { ...rest, four_eyes: true } : rest,
    })!;
    repos.auditLog.create({
      actor: actorOf(request),
      action: 'project.four_eyes_updated',
      target: project.id,
      details: { enabled },
    });
    publishProject('project.updated', updated);
    return { project: projectFor(ctx, request.auth, updated) };
  });

  app.post<Id>('/api/projects/:id/move', async (request) => {
    const position = parse(positionSchema, request.body);
    const project = findProject(ctx, request.params.id);
    const siblings = repos.projects.listSorted().filter((p) => p.id !== project.id);
    const updated = repos.projects.update(project.id, { sort: sortFor(siblings, position) })!;
    publishProject('project.updated', updated);
    return { project: projectFor(ctx, request.auth, updated) };
  });

  // Erases the project with everything that belongs to it, also files on the embedded runner
  // (HD-2b). Only the logged-in owner, never an API token, and only with the project key as
  // confirmation.
  app.delete<Id>('/api/projects/:id', { config: { ownerOnly: true } }, async (request, reply) => {
    const { confirm } = parse(z.object({ confirm: z.string().optional() }), request.body);
    const project = findProject(ctx, request.params.id);
    if (confirm !== project.slug) {
      throw new AppError(
        400,
        'board.confirm_mismatch',
        'Zur Bestätigung das Kürzel des Projekts angeben.',
      );
    }
    await deleteProject(ctx, project, actorOf(request));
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

  /**
   * Only for the embedded runner, which sees the folders of this machine; a remote runner has its
   * own. A warning, never a refusal.
   */
  const pathWarning = async (provider: string, path: string | null | undefined) =>
    ctx.config.embeddedRunner && provider === 'local' && path ? localPathWarning(path) : null;

  /** A project with repositories has exactly one primary one. */
  const keepOnePrimary = (projectId: string, preferred?: string) => {
    const all = repos.projectRepos.listByProject(projectId);
    const primary = all.find((r) => r.id === preferred) ?? all.find((r) => r.primary) ?? all.at(0);
    for (const repo of all) {
      const wanted = repo.id === primary?.id;
      if (repo.primary !== wanted) repos.projectRepos.update(repo.id, { primary: wanted });
    }
  };

  // Who a card can be given to: ids and names, never addresses.
  app.get<Id>('/api/projects/:id/people', async (request) => ({
    people: repos.access.people(findProject(ctx, request.params.id).id),
  }));

  app.get<Id>('/api/projects/:id/repos', async (request) => ({
    repos: repos.projectRepos.listByProject(findProject(ctx, request.params.id).id),
  }));

  // Where code goes, which token is used, which folder is read: only the logged-in owner.
  const owner = { config: { ownerOnly: true } };

  app.post<Id>('/api/projects/:id/repos', owner, async (request, reply) => {
    const input = parse(repoCreateSchema, request.body);
    const { check } = parse(repoCheckSchema, request.query);
    const project = findProject(ctx, request.params.id);
    checkConnection(input.connection_id);
    const warning = await pathWarning(input.provider, input.local_path);
    // `check` asks first: nothing is saved while there is something to say.
    if (warning && check === 'true') return { warning };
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
    return reply.status(201).send({ repo, ...(warning ? { warning } : {}) });
  });

  app.patch<RepoId>('/api/projects/:id/repos/:repoId', owner, async (request) => {
    const patch = parse(repoUpdateSchema, request.body);
    const project = findProject(ctx, request.params.id);
    const { check } = parse(repoCheckSchema, request.query);
    const current = findRepo(project.id, request.params.repoId);
    const { id } = current;
    checkConnection(patch.connection_id);
    const warning = await pathWarning(patch.provider ?? current.provider, patch.local_path);
    if (warning && check === 'true') return { warning };
    if (Object.keys(patch).length > 0) {
      repos.projectRepos.update(id, patch as Parameters<typeof repos.projectRepos.update>[1]);
      keepOnePrimary(project.id, patch.primary ? id : undefined);
      publish('project.updated', project.id, { project });
    }
    return { repo: repos.projectRepos.get(id), ...(warning ? { warning } : {}) };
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
