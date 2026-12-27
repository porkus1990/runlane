/**
 * Import of Personal Cockpit boards from uploaded files (AP 6.6, PLAN 17), available while the plugin
 * `personal-cockpit` is enabled. DEPRECATED alias (SY-8): the files are read with the preset and mapping of the
 * `git-files` connector (`sync/cockpit-upload.ts`), the same ones a synchronised source uses; the answers keep
 * their shape and carry a `Deprecation` header. Imported cards only land in columns that do not start runs, so
 * nothing ever starts by itself.
 */
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { createRepositories, sortKeyBetween } from '@runlane/db';
import { defaultColumns, type Column, type Project } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { createCard } from '../board/cards.ts';
import { AppError, parse } from '../errors.ts';
import { pluginService } from '../plugins/runtime.ts';
import { parseBoards, type ImportBoard, type ImportRole } from '../sync/cockpit-upload.ts';

const PROVIDER = 'cockpit';
const BODY_LIMIT = 8 * 1024 * 1024;

const filesSchema = z.object({
  files: z
    .array(z.object({ name: z.string().min(1).max(200), content: z.string() }))
    .min(1)
    .max(200),
});
const applySchema = filesSchema.extend({
  cards: z.array(z.string()).min(1),
  /** Language of the column names of projects and columns that are created. */
  locale: z.enum(['de', 'en']).optional(),
});

const config = { sessionOnly: true };

/** Marks the old routes as replaced by the `git-files` source with the profile "personal-cockpit". */
const deprecate = (reply: FastifyReply) => {
  reply.header('Deprecation', 'true');
  reply.header('Link', '</api/sync/connectors>; rel="successor-version"');
};

const cockpitImport: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const { repos } = ctx;

  const requirePlugin = () => {
    if (!pluginService(ctx).active('personal-cockpit')) {
      throw new AppError(409, 'cockpit.disabled', 'Das Plugin „Personal Cockpit“ ist nicht aktiv.');
    }
  };

  /** Keys of everything imported before, with the project it went to. */
  const imported = () =>
    new Map(
      repos.cards.search({}).flatMap((card) => {
        const ref = card.external_ref;
        // A card the sync took over keeps the key of its import.
        const key = ref?.provider === PROVIDER ? ref.id : ref?.['cockpit'];
        return typeof key === 'string' ? [[key, card.project_id] as const] : [];
      }),
    );

  /** The project of earlier imports of this board, even if renamed since; else the same slug. */
  const projectOf = (board: ImportBoard, known: Map<string, string>): Project | undefined => {
    const earlier = [...known].find(([key]) => key.startsWith(`${board.slug}/`));
    return earlier ? repos.projects.get(earlier[1]) : repos.projects.findBySlug(board.slug);
  };

  const createProject = (board: ImportBoard, actor: string, locale?: 'de' | 'en'): Project => {
    const project = ctx.db.transaction((tx) => {
      const inTx = createRepositories(tx);
      const last = inTx.projects.listSorted().at(-1);
      const created = inTx.projects.create({
        slug: board.slug,
        name: board.name,
        description: board.description,
        sort: sortKeyBetween(last?.sort ?? null, null),
      });
      let sort: string | null = null;
      for (const column of defaultColumns(locale)) {
        sort = sortKeyBetween(sort, null);
        inTx.columns.create({ ...column, project_id: created.id, sort });
      }
      inTx.auditLog.create({ actor, action: 'project.created', target: created.id });
      return created;
    });
    ctx.events.publish({ type: 'project.created', project_id: project.id, data: { project } });
    return project;
  };

  /** A column of this role without a trigger; adds one if the project has none. */
  const columnFor = (project: Project, role: ImportRole, locale?: 'de' | 'en'): Column => {
    const columns = repos.columns.listByProject(project.id);
    const found = columns.find((c) => c.role === role && c.trigger?.on_enter !== 'start_run');
    if (found) return found;
    const standard = defaultColumns(locale).find((c) => c.role === role)!.name;
    const column = repos.columns.create({
      project_id: project.id,
      name: columns.some((c) => c.name === standard) ? `${standard} (Import)` : standard,
      role,
      trigger: null,
      sort: sortKeyBetween(columns.at(-1)?.sort ?? null, null),
    });
    ctx.events.publish({ type: 'column.created', project_id: project.id, data: { column } });
    return column;
  };

  app.post(
    '/api/cockpit-import/preview',
    { config, bodyLimit: BODY_LIMIT },
    async (request, reply) => {
      deprecate(reply);
      requirePlugin();
      const { boards, ignored } = parseBoards(parse(filesSchema, request.body).files);
      const known = imported();
      return {
        ignored,
        boards: boards.map((board) => {
          const project = projectOf(board, known);
          return {
            slug: board.slug,
            name: project?.name ?? board.name,
            project: !project ? 'new' : project.archived ? 'archived' : 'existing',
            cards: board.cards.map(({ key, title, role, priority }) => ({
              key,
              title,
              role,
              priority,
              exists: known.has(key),
            })),
          };
        }),
      };
    },
  );

  app.post('/api/cockpit-import', { config, bodyLimit: BODY_LIMIT }, async (request, reply) => {
    deprecate(reply);
    requirePlugin();
    const input = parse(applySchema, request.body);
    const selected = new Set(input.cards);
    const known = imported();
    const actor = actorOf(request);
    const result = { projects: 0, cards: 0, skipped: 0 };
    for (const board of parseBoards(input.files).boards) {
      const wanted = board.cards.filter((card) => selected.has(card.key));
      const fresh = wanted.filter((card) => !known.has(card.key));
      result.skipped += wanted.length - fresh.length;
      if (fresh.length === 0) continue;
      let project = projectOf(board, known);
      if (project?.archived) {
        result.skipped += fresh.length;
        continue;
      }
      if (!project) {
        project = createProject(board, actor, input.locale);
        result.projects += 1;
      }
      const columns = new Map<ImportRole, Column>();
      for (const { key, role, ...values } of fresh) {
        let column = columns.get(role);
        if (!column) columns.set(role, (column = columnFor(project, role)));
        const card = createCard(ctx, project, { ...values, column_id: column.id }, actor);
        repos.cards.update(card.id, {
          external_ref: { provider: PROVIDER, type: 'board-card', id: key },
        });
        result.cards += 1;
      }
    }
    repos.auditLog.create({ actor, action: 'cockpit.imported', target: null, details: result });
    return result;
  });
};

export default cockpitImport;
