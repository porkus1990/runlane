/** Cards, comments and history (PLAN 5.2). The logic lives in `board/cards.ts`. */
import { followUps, originOf } from '../runs/follow-ups.ts';
import { unresolved } from '../runs/external.ts';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  agentConfigSchema,
  cardMoveSchema,
  commentCreateSchema,
  type Project,
} from '@runlane/shared';
import { actorOf, assertOwnerChange } from '../auth/guard.ts';
import { addComment, createCard, moveCard, updateCard } from '../board/cards.ts';
import { assertWithinLimits } from '../board/exec-limits.ts';
import { assertToolsReleased } from '../plugins/grants.ts';
import { pluginService } from '../plugins/runtime.ts';
import { apiCard, cardRef, findCard, findProject } from '../board/common.ts';
import { decodeCursor, encodeCursor, pageQuerySchema, visibleProjects } from '../board/listing.ts';
import {
  cardAddSchema,
  cardListQuerySchema,
  cardPatchSchema,
  toArchived,
  type CardListQuery,
} from '../board/schemas.ts';
import { AppError, parse } from '../errors.ts';

type Id = { Params: { id: string } };

/** Only the named settings change; `null` removes one. */
const agentPatchSchema = z.record(z.string(), z.unknown());

const merge = (current: object, patch: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries({ ...current, ...patch }).filter(([, value]) => value !== null),
  );

const cards: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const { repos } = ctx;

  const filterOf = (query: CardListQuery, project_id?: string) => {
    const { label, q, archived, ...filter } = query;
    return { ...filter, project_id, labels: label, q, archived: toArchived(archived) };
  };

  /** Newly added plugin tools need the owner's release in a shared project. */
  const released = (project: Project, before: string[] | undefined, next: string[] | undefined) =>
    assertToolsReleased(ctx, project, before, next, (id) => {
      return pluginService(ctx).active(id)?.manifest ?? null;
    });

  /** Cards of one project, all of them (the board needs the whole column set). */
  const list = (query: CardListQuery, project_id: string) =>
    repos.cards
      .page(filterOf(query, project_id))
      .rows.map(({ card, slug }) => apiCard({ slug }, card));

  /**
   * Across all projects that are not archived, e.g. `?role=waiting` for the start page. Filtering,
   * visibility and paging happen in SQL; `next_cursor` is `null` after the last page.
   */
  app.get('/api/cards', async (request) => {
    const query = parse(cardListQuerySchema, request.query);
    const { limit, cursor } = parse(pageQuerySchema, request.query);
    const [sort, id] = cursor ? decodeCursor(cursor, 2) : [];
    const { rows, more } = repos.cards.page({
      ...filterOf(query),
      visible_projects: visibleProjects(ctx, request.auth),
      skip_archived_projects: true,
      after: sort !== undefined && id !== undefined ? { sort, id } : undefined,
      limit,
    });
    const last = rows.at(-1);
    return {
      cards: rows.map(({ card, slug }) => apiCard({ slug }, card)),
      next_cursor: more && last ? encodeCursor([last.card.sort, last.card.id]) : null,
    };
  });

  /** Archived cards of a project are read page by page, the latest change first. */
  const paged = (query: CardListQuery, project_id: string, raw: unknown) => {
    const { limit, cursor } = parse(pageQuerySchema, raw);
    const [at, id] = cursor ? decodeCursor(cursor, 2) : [];
    const filter = filterOf(query, project_id);
    const newest = filter.archived === true;
    const { rows, more } = repos.cards.page({
      ...filter,
      newest,
      after: at !== undefined && id !== undefined ? { sort: at, id } : undefined,
      limit,
    });
    const last = rows.at(-1)?.card;
    return {
      cards: rows.map(({ card, slug }) => apiCard({ slug }, card)),
      next_cursor:
        more && last ? encodeCursor([newest ? last.updated_at : last.sort, last.id]) : null,
    };
  };

  app.get<Id>('/api/projects/:id/cards', async (request) => {
    const query = parse(cardListQuerySchema, request.query);
    const { id } = findProject(ctx, request.params.id);
    const raw = request.query as { view?: string; limit?: unknown; cursor?: unknown };
    if (raw.view === 'ids') return { ids: repos.cards.ids(filterOf(query, id)) };
    // Without `limit` or `cursor` the whole list, as before.
    return raw.limit === undefined && raw.cursor === undefined
      ? { cards: list(query, id) }
      : paged(query, id, request.query);
  });

  app.post<Id>('/api/projects/:id/cards', async (request, reply) => {
    const input = parse(cardAddSchema, request.body);
    const project = findProject(ctx, request.params.id);
    assertOwnerChange(request, undefined, input.agent_config?.review_after_success);
    assertOwnerChange(request, undefined, input.agent_config?.approval_level);
    assertWithinLimits(ctx, request, project, {}, input);
    released(project, undefined, input.agent_config?.tools);
    const card = createCard(ctx, project, input, actorOf(request));
    return reply.status(201).send({ card });
  });

  app.get<Id>('/api/cards/:id', async (request) => {
    const { card, project } = findCard(ctx, request.params.id);
    const events = repos.cardEvents.listByCard(card.id);
    const summary = ({
      number,
      role,
      ...other
    }: ReturnType<typeof repos.cards.related>[number]) => ({
      id: other.id,
      ref: cardRef(project, { number }),
      title: other.title,
      column_id: other.column_id,
      archived: other.archived,
      done: role === 'done',
    });
    // In the order of `depends_on`, as the card lists them.
    const needed = new Map(
      repos.cards.related(project.id, { ids: card.depends_on }).map((c) => [c.id, c]),
    );
    const origin = originOf(ctx, card.id);
    return {
      follow_ups: followUps(ctx, card.id).map(summary),
      origin: origin ? { ref: cardRef(project, origin), title: origin.title } : null,
      card: apiCard(project, card),
      comments: repos.cardComments.listByCard(card.id),
      events,
      external_pending: unresolved(events).map((e) => ({
        id: e.id,
        tool: e.payload.tool,
        run_id: e.payload.run_id,
      })),
      dependencies: card.depends_on.flatMap((id) => {
        const other = needed.get(id);
        return other ? [summary(other)] : [];
      }),
      dependents: repos.cards.related(project.id, { dependsOn: card.id }).map(summary),
    };
  });

  app.patch<Id>('/api/cards/:id', async (request) => {
    const { expected, ...patch } = parse(cardPatchSchema, request.body);
    if (patch.agent_config || patch.schedule !== undefined) {
      const { card, project } = findCard(ctx, request.params.id);
      assertWithinLimits(ctx, request, project, card, {
        agent_config: patch.agent_config ?? card.agent_config,
        schedule: patch.schedule === undefined ? card.schedule : patch.schedule,
      });
      released(project, card.agent_config.tools, patch.agent_config?.tools);
    }
    if (patch.agent_config) {
      const { card } = findCard(ctx, request.params.id);
      assertOwnerChange(
        request,
        card.agent_config.review_after_success,
        patch.agent_config.review_after_success,
      );
      assertOwnerChange(
        request,
        card.agent_config.approval_level,
        patch.agent_config.approval_level,
      );
    }
    return {
      card: updateCard(ctx, request.params.id, patch, actorOf(request), undefined, expected),
    };
  });

  /**
   * Merged here, not in the browser: two quick changes would otherwise each send the whole object
   * and the second one would drop the first.
   */
  app.patch<Id>('/api/cards/:id/agent-config', async (request) => {
    const patch = parse(agentPatchSchema, request.body);
    const { card, project } = findCard(ctx, request.params.id);
    const next: Record<string, unknown> = merge(card.agent_config, patch);
    if (patch.runner_selector) {
      const selector = merge(
        card.agent_config.runner_selector ?? {},
        parse(agentPatchSchema, patch.runner_selector),
      );
      if (Object.keys(selector).length > 0) next.runner_selector = selector;
      else delete next.runner_selector;
    }
    const agent_config = parse(agentConfigSchema, next);
    assertWithinLimits(ctx, request, project, card, { agent_config, schedule: card.schedule });
    released(project, card.agent_config.tools, agent_config.tools);
    assertOwnerChange(
      request,
      card.agent_config.review_after_success,
      agent_config.review_after_success,
    );
    assertOwnerChange(request, card.agent_config.approval_level, agent_config.approval_level);
    return { card: updateCard(ctx, card.id, { agent_config }, actorOf(request)) };
  });

  app.post<Id>('/api/cards/:id/move', async (request) => {
    const target = parse(cardMoveSchema, request.body);
    return { card: moveCard(ctx, request.params.id, target, actorOf(request)) };
  });

  app.get<Id>('/api/cards/:id/comments', async (request) => ({
    comments: repos.cardComments.listByCard(findCard(ctx, request.params.id).card.id),
  }));

  app.post<Id>('/api/cards/:id/comments', async (request, reply) => {
    const input = parse(commentCreateSchema, request.body);
    // Questions, answers, plans and summaries are written by runs; from outside they would pass
    // as part of an agent's dialogue. The contract keeps the field (v1 removes nothing).
    if (input.kind !== 'comment')
      throw new AppError(
        422,
        'board.comment_kind',
        'Hier sind nur normale Kommentare möglich. Antworten auf Rückfragen gehen an den Lauf.',
      );
    const comment = addComment(ctx, request.params.id, input, actorOf(request));
    return reply.status(201).send({ comment });
  });

  app.get<Id>('/api/cards/:id/events', async (request) => ({
    events: repos.cardEvents.listByCard(findCard(ctx, request.params.id).card.id),
  }));
};

export default cards;
