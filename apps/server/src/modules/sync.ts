/**
 * Sync API (SY-4): connectors, sources (owner only, they reference credentials),
 * boards of a source, links between boards and projects, dry run, run now, runs and conflicts.
 *
 * The engine and the connector registry are reached only through `ctx.sync` (`sync/api-ports.ts`).
 * Everything here reads and writes the database through the repositories; secrets never appear in
 * an answer (a source only names its connection by id), audit entries carry ids and counts only.
 */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { createRepositories, sortKeyBetween } from '@runlane/db';
import {
  defaultColumns,
  projectCreateSchema,
  syncMappingSchema,
  type SyncMapping,
} from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { syncProfileNames } from '../sync/profiles.ts';
import { WEBHOOK_CONNECTION_TYPE } from '../sync/webhooks.ts';
import { findCard, findProject } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound, parse } from '../errors.ts';
import {
  SYNC_API_LIMITS,
  boardsLinkSchema,
  boardsQuerySchema,
  hintResolveSchema,
  linkCreateSchema,
  linkUpdateSchema,
  pageQuerySchema,
  resolveSchema,
  sourceCreateSchema,
  sourceUpdateSchema,
} from '../sync/api-schemas.ts';
import {
  assertConnectionUsable,
  assertMapping,
  assertSchedule,
  boardView,
  conflictView,
  linkView,
  runView,
  services,
  slugFor,
  sourceView,
} from '../sync/api-rules.ts';
import { defaultDirection } from '../sync/engine/mapping.ts';
import { userPauseKey } from '../sync/git-issues-link.ts';

const owner = { ownerOnly: true };
const busy = { rateLimit: { max: 30, timeWindow: '1 minute' } };

type SourceId = { Params: { id: string } };
type SourceBoard = { Params: { id: string; board: string } };
type ProjectId = { Params: { id: string } };
type ProjectLink = { Params: { id: string; link: string } };
type ProjectConflict = { Params: { id: string; conflict: string } };
type ProjectCard = { Params: { id: string; card: string } };

/** Only the logged-in owner may approve trigger columns (like `assertOwnerChange`). */
const isOwner = (request: FastifyRequest) =>
  request.auth?.kind === 'session' && request.auth.user.role === 'owner';

const sourceNotFound = () =>
  new AppError(404, 'sync.source_not_found', 'Die Quelle gibt es nicht.');
const boardNotFound = () => new AppError(404, 'sync.board_not_found', 'Das Board gibt es nicht.');
const linkNotFound = () =>
  new AppError(404, 'sync.link_not_found', 'Die Verknüpfung gibt es nicht.');
const linkExists = () =>
  new AppError(409, 'sync.link_exists', 'Dieses Board ist mit dem Projekt schon verknüpft.');

/** Page of `limit` rows out of `limit + 1` fetched ones, and the cursor of the next page. */
function paged<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, next_cursor: rows.length > limit ? items.at(-1)!.id : null };
}

const syncModule: FastifyPluginAsync = async (app) => {
  const ctx: AppContext = app.ctx;
  const { repos } = ctx;

  const audit = (
    request: FastifyRequest,
    action: string,
    target: string,
    details: Record<string, unknown> = {},
  ) => repos.auditLog.create({ actor: actorOf(request), action, target, details });

  const source = (id: string) =>
    repos.syncSources.get(id) ??
    (() => {
      throw sourceNotFound();
    })();

  /** The link of the project in the path; a link of another project is "not found". */
  const linkOf = (request: FastifyRequest & { params: { id: string; link: string } }) => {
    const project = findProject(ctx, request.params.id);
    const link = repos.syncLinks.get(request.params.link);
    if (!link || link.project_id !== project.id) throw linkNotFound();
    return { project, link };
  };

  /** Mapping of a request: stored profile, own mapping or the empty default. */
  function mappingFor(
    connector: string,
    input: { profile?: string | undefined; mapping?: SyncMapping | undefined },
  ): SyncMapping {
    if (input.mapping) return input.mapping;
    if (input.profile !== undefined) {
      const found = services(ctx).registry.profile(connector, input.profile);
      if (!found) throw new AppError(400, 'sync.unknown_profile', 'Das Profil gibt es nicht.');
      return syncMappingSchema.parse(found);
    }
    return syncMappingSchema.parse({});
  }

  // ---- Connectors -------------------------------------------------------------------------

  app.get('/api/sync/connectors', async () => ({
    connectors: (ctx.sync?.registry.list() ?? []).map((c) => ({
      name: c.name,
      version: c.version,
      title: c.title,
      capabilities: c.capabilities,
      config_schema: c.configSchema,
      profiles: syncProfileNames(ctx, c.name),
    })),
  }));

  // ---- Sources (owner only) ---------------------------------------------------------------

  app.get('/api/sync/sources', { config: owner }, async () => ({
    sources: repos.syncSources.list().map((row) => sourceView(ctx, row)),
  }));

  const directionFor = (connector: string, mapping: Parameters<typeof defaultDirection>[1]) =>
    defaultDirection(services(ctx).registry.get(connector)?.capabilities ?? [], mapping);

  function checkedConfig(connector: string, config: unknown): Record<string, unknown> {
    const info = services(ctx).registry.get(connector);
    if (!info) {
      throw new AppError(400, 'sync.unknown_connector', 'Diesen Konnektor gibt es nicht.');
    }
    const result = info.validateConfig(config);
    if (!result.ok) {
      throw new AppError(
        400,
        'sync.invalid_config',
        'Die Konfiguration passt nicht zum Konnektor.',
        result.issues.slice(0, 20),
      );
    }
    return result.config;
  }

  app.post('/api/sync/sources', { config: owner }, async (request, reply) => {
    const input = parse(sourceCreateSchema, request.body);
    const config = checkedConfig(input.connector, input.config);
    assertSchedule(input.schedule);
    assertConnectionUsable(ctx, input.connection_id, null);
    const row = repos.syncSources.create({ ...input, config });
    audit(request, 'sync.source_created', row.id, {
      connector: row.connector,
      connection_id: row.connection_id,
    });
    return reply.status(201).send({ source: sourceView(ctx, row) });
  });

  app.get<SourceId>('/api/sync/sources/:id', { config: owner }, async (request) => ({
    source: sourceView(ctx, source(request.params.id)),
  }));

  app.patch<SourceId>('/api/sync/sources/:id', { config: owner }, async (request) => {
    const existing = source(request.params.id);
    const patch = parse(sourceUpdateSchema, request.body);
    const values: Partial<typeof existing> = {};
    if (patch.name !== undefined) values.name = patch.name;
    if (patch.config !== undefined) values.config = checkedConfig(existing.connector, patch.config);
    if (patch.schedule !== undefined) {
      assertSchedule(patch.schedule);
      values.schedule = patch.schedule;
    }
    if (patch.new_boards !== undefined) values.new_boards = patch.new_boards;
    if (patch.connection_id !== undefined) {
      assertConnectionUsable(ctx, patch.connection_id, null);
      // Every project that already syncs from this source must still be allowed to use the key.
      for (const link of repos.syncLinks.listBySource(existing.id)) {
        assertConnectionUsable(ctx, patch.connection_id, link.project_id);
      }
      values.connection_id = patch.connection_id;
    }
    if (patch.status !== undefined) {
      values.status = patch.status;
      // Re-activating clears the last failure; the engine sets it again if it still fails.
      if (patch.status === 'active') values.last_error_code = null;
    }
    const row = repos.syncSources.update(existing.id, values) ?? existing;
    if (
      patch.config !== undefined ||
      patch.connection_id !== undefined ||
      patch.status === 'active'
    ) {
      for (const link of repos.syncLinks.listBySource(row.id))
        ctx.sync?.engine.linkChanged(link.id);
    }
    audit(request, 'sync.source_updated', row.id, { fields: Object.keys(patch) });
    return { source: sourceView(ctx, row) };
  });

  /** The webhook secret of a deleted link is removed with it (connection type `sync_webhook`, `config.link_id`). */
  function dropWebhooks(linkIds: string[], request: FastifyRequest): void {
    const wanted = new Set(linkIds);
    for (const connection of repos.connections.listByType(WEBHOOK_CONNECTION_TYPE)) {
      if (wanted.has(String(connection.config['link_id'] ?? ''))) {
        ctx.connections.delete(connection.id, actorOf(request));
      }
    }
  }

  app.delete<SourceId>('/api/sync/sources/:id', { config: owner }, async (request, reply) => {
    const existing = source(request.params.id);
    const linkRows = repos.syncLinks.listBySource(existing.id);
    const links = linkRows.length;
    repos.syncSources.delete(existing.id);
    dropWebhooks(
      linkRows.map((l) => l.id),
      request,
    );
    // Cards stay; only the sync rows (boards, links, items, conflicts, runs) go.
    audit(request, 'sync.source_deleted', existing.id, { connector: existing.connector, links });
    return reply.status(204).send();
  });

  // ---- Boards of a source (owner only) ------------------------------------------------------

  app.get<SourceId>('/api/sync/sources/:id/boards', { config: owner }, async (request) => {
    const existing = source(request.params.id);
    const query = parse(boardsQuerySchema, request.query);
    const limit = query.limit ?? SYNC_API_LIMITS.pageDefault;
    const rows = repos.syncBoards.pageBySource(existing.id, {
      ...(query.state ? { state: query.state } : {}),
      after: query.cursor ?? null,
      limit: limit + 1,
    });
    const { items, next_cursor } = paged(rows, limit);
    const links = repos.syncLinks.listBySource(existing.id);
    return { boards: items.map((row) => boardView(row, links)), next_cursor };
  });

  app.post<SourceId>(
    '/api/sync/sources/:id/discover',
    { config: { ...owner, ...busy } },
    async (request, reply) => {
      const existing = source(request.params.id);
      const { runId } = await services(ctx).engine.discover(existing.id);
      audit(request, 'sync.discover_requested', existing.id);
      return reply.status(202).send({ run_id: runId });
    },
  );

  app.post<SourceBoard>(
    '/api/sync/sources/:id/boards/:board/ignore',
    { config: owner },
    async (request) => {
      const existing = source(request.params.id);
      const board = repos.syncBoards.get(request.params.board);
      if (!board || board.source_id !== existing.id) throw boardNotFound();
      if (repos.syncLinks.listByBoard(board.id).length > 0) {
        throw new AppError(
          409,
          'sync.board_linked',
          'Das Board ist verknüpft. Zuerst die Verknüpfung entfernen.',
        );
      }
      const row = repos.syncBoards.setState(board.id, 'ignored') ?? board;
      audit(request, 'sync.board_ignored', board.id, { source_id: existing.id });
      return { board: boardView(row, []) };
    },
  );

  /** Several boards at once: existing or new project per board, one transaction, one audit entry each. */
  app.post<SourceId>(
    '/api/sync/sources/:id/boards/link',
    { config: owner },
    async (request, reply) => {
      const existing = source(request.params.id);
      const input = parse(boardsLinkSchema, request.body);

      // Phase 1: validate everything; nothing is written if any entry is wrong.
      const takenSlugs = new Set<string>();
      const seen = new Set<string>();
      const plan = input.boards.map((entry) => {
        const board = repos.syncBoards.get(entry.board_id);
        if (!board || board.source_id !== existing.id) throw boardNotFound();
        if (seen.has(board.id)) {
          throw new AppError(400, 'sync.duplicate_board', 'Ein Board ist doppelt aufgeführt.');
        }
        seen.add(board.id);
        const mapping = mappingFor(existing.connector, entry);
        if (entry.project_id !== undefined) {
          const project = findProjectOrFail(entry.project_id);
          if (repos.syncLinks.findByBoardAndProject(board.id, project.id)) throw linkExists();
          assertConnectionUsable(ctx, existing.connection_id, project.id);
          assertMapping(mapping, repos.columns.listByProject(project.id), true);
          return { entry, board, mapping, project, slug: null as string | null };
        }
        const create = entry.create!;
        let slug: string;
        if (create.slug !== undefined) {
          if (repos.projects.findBySlug(create.slug) || takenSlugs.has(create.slug)) {
            throw new AppError(409, 'board.slug_taken', 'Dieses Kürzel wird schon verwendet.');
          }
          slug = create.slug;
        } else {
          slug = slugFor(create.name, (s) => !!repos.projects.findBySlug(s) || takenSlugs.has(s));
        }
        takenSlugs.add(slug);
        assertConnectionUsable(ctx, existing.connection_id, 'new');
        assertMapping(mapping, null, true);
        return { entry, board, mapping, project: null, slug };
      });

      // Phase 2: one transaction; any failure rolls everything back.
      const created = ctx.db.transaction((tx) => {
        const inTx = createRepositories(tx);
        return plan.map((step) => {
          let projectId: string;
          let slug: string;
          let isNew = false;
          if (step.project) {
            projectId = step.project.id;
            slug = step.project.slug;
          } else {
            const last = inTx.projects.listSorted().at(-1);
            const project = inTx.projects.create({
              ...projectCreateSchema.parse({ slug: step.slug, name: step.entry.create!.name }),
              sort: sortKeyBetween(last?.sort ?? null, null),
            });
            let sort: string | null = null;
            for (const column of defaultColumns(input.locale)) {
              sort = sortKeyBetween(sort, null);
              inTx.columns.create({ ...column, project_id: project.id, sort });
            }
            inTx.auditLog.create({
              actor: actorOf(request),
              action: 'project.created',
              target: project.id,
            });
            projectId = project.id;
            slug = project.slug;
            isNew = true;
          }
          const link = inTx.syncLinks.create({
            source_id: existing.id,
            board_id: step.board.id,
            project_id: projectId,
            direction: step.entry.direction ?? directionFor(existing.connector, step.mapping),
            mapping: step.mapping,
            conflict_rule: step.entry.conflict_rule ?? 'runlane_leads',
          });
          inTx.syncBoards.setState(step.board.id, 'linked');
          inTx.auditLog.create({
            actor: actorOf(request),
            action: 'sync.link_created',
            target: link.id,
            details: {
              source_id: existing.id,
              board_id: step.board.id,
              project_id: projectId,
              direction: link.direction,
              conflict_rule: link.conflict_rule,
              project_created: isNew,
            },
          });
          if (step.mapping.allow_trigger_columns) {
            inTx.auditLog.create({
              actor: actorOf(request),
              action: 'sync.trigger_columns_allowed',
              target: link.id,
              details: { project_id: projectId },
            });
          }
          return { linkId: link.id, projectId, slug, isNew };
        });
      });
      for (const item of created.filter((c) => c.isNew)) {
        ctx.events.publish({
          type: 'project.created',
          project_id: item.projectId,
          data: { project: repos.projects.get(item.projectId) },
        });
      }
      return reply.status(201).send({
        links: created.map((c) => ({
          link: linkView(ctx, repos.syncLinks.get(c.linkId)!),
          project: { id: c.projectId, slug: c.slug, created: c.isNew },
        })),
      });
    },
  );

  function findProjectOrFail(idOrSlug: string) {
    const project = repos.projects.get(idOrSlug) ?? repos.projects.findBySlug(idOrSlug);
    if (!project) throw new AppError(404, 'sync.project_not_found', 'Das Projekt gibt es nicht.');
    return project;
  }

  // ---- Links of a project (read: every member; change: lead and owner) ----------------------

  app.get<ProjectId>('/api/projects/:id/sync-links', async (request) => {
    const project = findProject(ctx, request.params.id);
    return { links: repos.syncLinks.listByProject(project.id).map((row) => linkView(ctx, row)) };
  });

  app.get<ProjectLink>('/api/projects/:id/sync-links/:link', async (request) => ({
    link: linkView(ctx, linkOf(request).link),
  }));

  app.post<ProjectId>('/api/projects/:id/sync-links', async (request, reply) => {
    const project = findProject(ctx, request.params.id);
    const input = parse(linkCreateSchema, request.body);
    const board = repos.syncBoards.get(input.board_id);
    if (!board) throw boardNotFound();
    const src = source(board.source_id);
    if (repos.syncLinks.findByBoardAndProject(board.id, project.id)) throw linkExists();
    const mapping = mappingFor(src.connector, input);
    assertConnectionUsable(ctx, src.connection_id, project.id);
    assertMapping(mapping, repos.columns.listByProject(project.id), isOwner(request));
    const link = ctx.db.transaction((tx) => {
      const inTx = createRepositories(tx);
      const created = inTx.syncLinks.create({
        source_id: src.id,
        board_id: board.id,
        project_id: project.id,
        direction: input.direction ?? directionFor(src.connector, mapping),
        mapping,
        conflict_rule: input.conflict_rule ?? 'runlane_leads',
      });
      inTx.syncBoards.setState(board.id, 'linked');
      return created;
    });
    audit(request, 'sync.link_created', link.id, {
      source_id: src.id,
      board_id: board.id,
      project_id: project.id,
      direction: link.direction,
      conflict_rule: link.conflict_rule,
      project_created: false,
    });
    if (mapping.allow_trigger_columns) {
      audit(request, 'sync.trigger_columns_allowed', link.id, { project_id: project.id });
    }
    return reply.status(201).send({ link: linkView(ctx, link) });
  });

  app.patch<ProjectLink>('/api/projects/:id/sync-links/:link', async (request) => {
    const { project, link } = linkOf(request);
    const patch = parse(linkUpdateSchema, request.body);
    const values: Partial<typeof link> = {};
    if (patch.direction !== undefined) values.direction = patch.direction;
    if (patch.conflict_rule !== undefined) values.conflict_rule = patch.conflict_rule;
    if (patch.status !== undefined) {
      values.status = patch.status;
      if (patch.status === 'active') values.last_error_code = null;
    }
    let approved = false;
    if (patch.mapping !== undefined) {
      const { usesTrigger } = assertMapping(
        patch.mapping,
        repos.columns.listByProject(project.id),
        isOwner(request),
      );
      approved =
        usesTrigger && patch.mapping.allow_trigger_columns && !link.mapping.allow_trigger_columns;
      values.mapping = patch.mapping;
    }
    const row = repos.syncLinks.update(link.id, values) ?? link;
    // Kept apart from the status, so that nothing automatic (issue sync settings, restart) resumes the link.
    if (patch.status === 'paused') repos.settings.setValue(userPauseKey(link.id), true);
    if (patch.status === 'active') {
      const mark = repos.settings.findByKey(userPauseKey(link.id));
      if (mark) repos.settings.delete(mark.id);
    }
    audit(request, 'sync.link_updated', link.id, {
      project_id: project.id,
      fields: Object.keys(patch),
    });
    if (approved) {
      audit(request, 'sync.trigger_columns_allowed', link.id, { project_id: project.id });
    }
    if (patch.direction !== undefined || patch.mapping !== undefined || patch.status === 'active')
      ctx.sync?.engine.linkChanged(link.id);
    return { link: linkView(ctx, row) };
  });

  app.delete<ProjectLink>('/api/projects/:id/sync-links/:link', async (request, reply) => {
    const { project, link } = linkOf(request);
    ctx.db.transaction((tx) => {
      const inTx = createRepositories(tx);
      inTx.syncLinks.delete(link.id);
      // A board without any link is only "seen" again, not "linked".
      if (inTx.syncLinks.listByBoard(link.board_id).length === 0) {
        inTx.syncBoards.setState(link.board_id, 'proposed');
      }
    });
    dropWebhooks([link.id], request);
    // Cards stay in the project; only the mapping rows go (the plan: never delete cards).
    audit(request, 'sync.link_deleted', link.id, {
      project_id: project.id,
      source_id: link.source_id,
    });
    return reply.status(204).send();
  });

  app.post<ProjectLink>(
    '/api/projects/:id/sync-links/:link/preview',
    { config: busy },
    async (request) => {
      const { link } = linkOf(request);
      const preview = await services(ctx).engine.previewLink(link.id, {
        limit: SYNC_API_LIMITS.previewMax,
      });
      return {
        changes: preview.changes.slice(0, SYNC_API_LIMITS.previewMax).map((c) => ({
          kind: c.kind,
          external_id: c.external_id,
          title: c.title.slice(0, 200),
          fields: c.fields.slice(0, 50),
        })),
        total: Math.max(preview.total, preview.changes.length),
        truncated: preview.truncated || preview.changes.length > SYNC_API_LIMITS.previewMax,
      };
    },
  );

  app.post<ProjectLink>(
    '/api/projects/:id/sync-links/:link/run',
    { config: busy },
    async (request, reply) => {
      const { project, link } = linkOf(request);
      if (link.status === 'paused') {
        throw new AppError(409, 'sync.link_paused', 'Die Verknüpfung ist pausiert.');
      }
      const { runId } = await services(ctx).engine.runNow(link.id);
      audit(request, 'sync.run_requested', link.id, { project_id: project.id });
      return reply.status(202).send({ run_id: runId });
    },
  );

  app.get<ProjectLink>('/api/projects/:id/sync-links/:link/runs', async (request) => {
    const { link } = linkOf(request);
    const query = parse(pageQuerySchema, request.query);
    const limit = query.limit ?? SYNC_API_LIMITS.pageDefault;
    const rows = repos.syncRuns.pageByLink(link.id, query.cursor ?? null, limit + 1);
    const { items, next_cursor } = paged(rows, limit);
    return { runs: items.map(runView), next_cursor };
  });

  // ---- Hints of a card (lead and owner) ------------------------------------------------------

  /** The card of the project in the path; a card of another project is "not found". */
  const cardOf = (request: FastifyRequest & { params: { id: string; card: string } }) => {
    const project = findProject(ctx, request.params.id);
    const { card } = findCard(ctx, request.params.card);
    if (card.project_id !== project.id) throw notFound();
    return { project, card };
  };

  app.get<ProjectId>('/api/projects/:id/sync-hints', async (request) => {
    const project = findProject(ctx, request.params.id);
    return { cards: repos.syncItems.attentionByProject(project.id) };
  });

  app.get<ProjectCard>(
    '/api/projects/:id/sync-hints/:card',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request) => {
      const { project, card } = cardOf(request);
      const found = await services(ctx).engine.cardHints(project.id, card.id);
      return ctx.redactor.redactDeep(found);
    },
  );

  app.post<ProjectCard>('/api/projects/:id/sync-hints/:card/resolve', async (request) => {
    const { project, card } = cardOf(request);
    const { choice, hints } = parse(hintResolveSchema, request.body);
    const result = await services(ctx).engine.resolveHints(
      project.id,
      card.id,
      hints,
      choice,
      actorOf(request),
    );
    audit(request, 'sync.hints_resolved', card.id, {
      project_id: project.id,
      choice,
      count: result.resolved,
    });
    return result;
  });

  // ---- Conflicts (lead and owner) ------------------------------------------------------------

  app.get<ProjectId>('/api/projects/:id/sync-conflicts', async (request) => {
    const project = findProject(ctx, request.params.id);
    const query = parse(pageQuerySchema, request.query);
    const limit = query.limit ?? SYNC_API_LIMITS.pageDefault;
    const linkIds = repos.syncLinks.listByProject(project.id).map((l) => l.id);
    const rows = repos.syncConflicts.pageOpenByLinks(linkIds, query.cursor ?? null, limit + 1);
    const { items, next_cursor } = paged(rows, limit);
    return { conflicts: items.map((row) => conflictView(ctx, row)), next_cursor };
  });

  app.get<ProjectConflict>(
    '/api/projects/:id/sync-conflicts/:conflict/values',
    { config: busy },
    async (request) => {
      const project = findProject(ctx, request.params.id);
      const conflict = repos.syncConflicts.get(request.params.conflict);
      const link = conflict && repos.syncLinks.get(conflict.link_id);
      if (!conflict || !link || link.project_id !== project.id) {
        throw new AppError(404, 'sync.conflict_not_found', 'Den Konflikt gibt es nicht.');
      }
      // Values come from the card and a fresh read of the external item; secrets are masked like everywhere.
      const values = await services(ctx).engine.conflictValues(conflict.id);
      return { values: ctx.redactor.redactDeep(values) };
    },
  );

  app.post<ProjectConflict>(
    '/api/projects/:id/sync-conflicts/:conflict/resolve',
    async (request) => {
      const project = findProject(ctx, request.params.id);
      const { choice } = parse(resolveSchema, request.body);
      const conflict = repos.syncConflicts.get(request.params.conflict);
      const link = conflict && repos.syncLinks.get(conflict.link_id);
      if (!conflict || !link || link.project_id !== project.id) {
        throw new AppError(404, 'sync.conflict_not_found', 'Den Konflikt gibt es nicht.');
      }
      if (conflict.state !== 'open') {
        throw new AppError(409, 'sync.conflict_resolved', 'Der Konflikt ist schon gelöst.');
      }
      await services(ctx).engine.resolveConflict(conflict.id, choice, actorOf(request));
      // The engine executes the write; the audit entry (no values) is written here.
      audit(request, 'sync.conflict_resolved', conflict.id, {
        project_id: project.id,
        link_id: link.id,
        field: conflict.field,
        choice,
      });
      return { conflict: conflictView(ctx, repos.syncConflicts.get(conflict.id) ?? conflict) };
    },
  );
};

export default syncModule;
