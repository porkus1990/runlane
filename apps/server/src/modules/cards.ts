/** Cards, comments and history (PLAN 5.2). The logic lives in `board/cards.ts`. */
import { unresolved } from '../runs/external.ts';
import { visible } from '../auth/access.ts';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  agentConfigSchema,
  cardMoveSchema,
  cardUpdateSchema,
  commentCreateSchema,
  type Card,
} from '@werkbank/shared';
import { actorOf, assertOwnerChange } from '../auth/guard.ts';
import { addComment, createCard, moveCard, updateCard } from '../board/cards.ts';
import { apiCard, apiCards, cardRef, findCard, findProject } from '../board/common.ts';
import {
  cardAddSchema,
  cardListQuerySchema,
  toArchived,
  type CardListQuery,
} from '../board/schemas.ts';
import { parse } from '../errors.ts';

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

  const list = (query: CardListQuery, project_id?: string) => {
    const { label, q, archived, ...filter } = query;
    const found = repos.cards.search({ ...filter, project_id, archived: toArchived(archived) });
    const needle = q?.trim().toLowerCase();
    return apiCards(ctx, found).filter(
      (card) =>
        label.every((l) => card.labels.includes(l)) &&
        (!needle ||
          [card.ref, card.title, card.body].some((text) => text.toLowerCase().includes(needle))),
    );
  };

  /** Across all projects that are not archived, e.g. `?role=waiting` for the start page. */
  app.get('/api/cards', async (request) => {
    const hidden = new Set(
      repos.projects
        .list()
        .filter((p) => p.archived || !visible(ctx, request.auth, p.id))
        .map((p) => p.id),
    );
    const all = list(parse(cardListQuerySchema, request.query));
    return { cards: all.filter((c) => !hidden.has(c.project_id)) };
  });

  app.get<Id>('/api/projects/:id/cards', async (request) => {
    const query = parse(cardListQuerySchema, request.query);
    const cards = list(query, findProject(ctx, request.params.id).id);
    return (request.query as { view?: string }).view === 'ids'
      ? { ids: cards.map((c) => c.id) }
      : { cards };
  });

  app.post<Id>('/api/projects/:id/cards', async (request, reply) => {
    const input = parse(cardAddSchema, request.body);
    const project = findProject(ctx, request.params.id);
    assertOwnerChange(request, undefined, input.agent_config?.review_after_success);
    assertOwnerChange(request, undefined, input.agent_config?.approval_level);
    const card = createCard(ctx, project, input, actorOf(request));
    return reply.status(201).send({ card });
  });

  app.get<Id>('/api/cards/:id', async (request) => {
    const { card, project } = findCard(ctx, request.params.id);
    const events = repos.cardEvents.listByCard(card.id);
    const summary = (other: Card) => ({
      id: other.id,
      ref: cardRef(project, other),
      title: other.title,
      column_id: other.column_id,
      archived: other.archived,
      done: repos.columns.get(other.column_id)?.role === 'done',
    });
    return {
      card: apiCard(project, card),
      comments: repos.cardComments.listByCard(card.id),
      events,
      external_pending: unresolved(events).map((e) => ({
        id: e.id,
        tool: e.payload.tool,
        run_id: e.payload.run_id,
      })),
      dependencies: card.depends_on.flatMap((id) => {
        const other = repos.cards.get(id);
        return other?.project_id === project.id ? [summary(other)] : [];
      }),
      dependents: repos.cards
        .search({ project_id: project.id })
        .filter((c) => c.depends_on.includes(card.id))
        .map(summary),
    };
  });

  app.patch<Id>('/api/cards/:id', async (request) => {
    const patch = parse(cardUpdateSchema, request.body);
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
    return { card: updateCard(ctx, request.params.id, patch, actorOf(request)) };
  });

  /**
   * Merged here, not in the browser: two quick changes would otherwise each send the whole object
   * and the second one would drop the first.
   */
  app.patch<Id>('/api/cards/:id/agent-config', async (request) => {
    const patch = parse(agentPatchSchema, request.body);
    const { card } = findCard(ctx, request.params.id);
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
    const comment = addComment(ctx, request.params.id, input, actorOf(request));
    return reply.status(201).send({ comment });
  });

  app.get<Id>('/api/cards/:id/events', async (request) => ({
    events: repos.cardEvents.listByCard(findCard(ctx, request.params.id).card.id),
  }));
};

export default cards;
