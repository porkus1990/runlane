/** Run API, live streams, automation switches and the background work of the run service. */
import { warnLog } from '../log.ts';
import { permissions, visible } from '../auth/access.ts';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { idSchema, runStatusSchema, type RunEventRecord } from '@runlane/shared';
import { lineCommentSchema, MAX_LINE_COMMENTS } from '@runlane/shared/run-diff';
import { actorOf, currentAuth } from '../auth/guard.ts';
import { onCardEntered } from '../board/hooks.ts';
import { cardRef, findCard } from '../board/common.ts';
import { decodeCursor, encodeCursor, pageQuerySchema, visibleProjects } from '../board/listing.ts';
import { AppError, parse } from '../errors.ts';
import { assertRunKnowledgeCurrent } from '../planning/context.ts';
import { runnerHub } from '../runners/hub.ts';
import { prerequisites, openDependencies, recordBlockedStart } from '../runs/ready.ts';
import { runService, runSummary } from '../runs/service.ts';
import {
  automationPatchSchema,
  automationState,
  MAX_TOKENS_KEY,
  MAX_TURNS_KEY,
  maxRunsPerCard,
  RUNS_PER_CARD_KEY,
} from '../runs/settings.ts';
import { resolveExternal } from '../runs/external.ts';
import { settleOrigin } from '../runs/follow-ups.ts';
import { reviewNow } from '../runs/review.ts';
import { lineRework } from '../runs/line-comments.ts';
import { countedToday } from '../runs/daily.ts';
import { lastFailure } from '../runs/last-failure.ts';
import { Triggers } from '../runs/triggers.ts';

const TICK_MS = 10_000;
const HEARTBEAT_MS = 25_000;

const listSchema = pageQuerySchema.extend({
  view: z.enum(['board', 'active']).optional(),
  offset: z.coerce.number().int().min(0).max(1e8).optional(),
  q: z.string().trim().max(200).optional(),
  card_id: idSchema.optional(),
  project_id: idSchema.optional(),
  /** May be repeated. */
  status: z.preprocess(
    (value) => (value === undefined ? [] : [value].flat()),
    z.array(runStatusSchema),
  ),
});
const eventsSchema = z.object({
  after: z.coerce.number().int().min(-1).default(-1),
  limit: z.coerce.number().int().min(1).max(2000).default(500),
});
const textSchema = z.object({
  question_id: idSchema.optional(),
  option_id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,48}$/)
    .optional(),
  text: z.string().trim().min(1).max(20_000),
});
const reworkSchema = z
  .object({
    feedback: z.string().trim().min(1).max(20_000).optional(),
    comments: z.array(lineCommentSchema).max(MAX_LINE_COMMENTS).default([]),
  })
  .refine((body) => body.feedback !== undefined || body.comments.length > 0, {
    message: 'feedback oder comments fehlt.',
  });

type Id = { Params: { id: string } };

const runs: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const service = runService(ctx);
  const triggers = new Triggers(ctx, service);
  service.log = triggers.log = warnLog(app.log);
  runnerHub(ctx).setDispatcher(service);

  onCardEntered(app, (entered) => {
    triggers.entered(entered);
    settleOrigin(ctx, entered.card.id, entered.to_column_id);
  });
  // A finished dependency may release waiting cards.
  service.onRunEnded = () => queueMicrotask(() => triggers.process());

  let timer: NodeJS.Timeout | undefined;
  const tick = () => {
    try {
      triggers.process(Date.now(), false);
      service.sweep();
    } catch (error) {
      app.log.error({ err: error }, 'run service tick failed');
    }
  };
  app.addHook('onReady', async () => {
    triggers.process();
    service.sweep();
    timer = setInterval(tick, TICK_MS);
    timer.unref();
  });

  const streams = new Set<() => void>();
  app.addHook('preClose', async () => {
    clearInterval(timer);
    for (const close of streams) close();
  });

  /** Filters, visibility and paging run in SQL; `next_cursor` is `null` after the last page. */
  app.get('/api/runs', async (request) => {
    const query = parse(listSchema, request.query);
    const { card_id, project_id, status, limit, cursor, q, view, offset = 0 } = query;
    if (view === 'board') {
      if (!project_id || !visible(ctx, request.auth, project_id)) return { runs: [], next: null };
      const rows = ctx.repos.runs.latestByProject(project_id, offset, 501);
      return { runs: rows.slice(0, 500), next: rows.length > 500 ? offset + 500 : null };
    }
    const activity = (run: { id: string; status: string }) =>
      run.status === 'running' ? { activity: ctx.repos.runEvents.activity(run.id) } : {};
    // Offset paging for the workspace pages (`view=active` or `offset`).
    if (!q && !cursor && (view === 'active' || query.offset !== undefined)) {
      const slugs = new Map(ctx.repos.projects.list().map((p) => [p.id, p]));
      const ids = [...slugs.keys()].filter(
        (id) => (!project_id || project_id === id) && visible(ctx, request.auth, id),
      );
      const rows = ctx.repos.runs.pageWithCards(ids, {
        statuses: status,
        cardId: card_id,
        limit: limit + 1,
        offset,
      });
      return {
        runs: rows.slice(0, limit).map(({ run, card }) => ({
          ...runSummary(run),
          ...activity(run),
          card: { id: card.id, ref: cardRef(slugs.get(card.project_id)!, card), title: card.title },
        })),
        ...(view === 'active' ? { next: rows.length > limit ? offset + limit : null } : {}),
      };
    }
    // Cursor paging (HA-1), also the search.
    const [after_id] = cursor ? decodeCursor(cursor, 1) : [];
    const { rows, more } = ctx.repos.runs.page({
      card_id,
      project_id,
      status,
      q: q || undefined,
      visible_projects: visibleProjects(ctx, request.auth),
      after_id,
      limit,
    });
    const last = rows.at(-1);
    return {
      runs: rows.map(({ run, card, slug }) => ({
        ...run,
        ...activity(run),
        card: { id: card.id, ref: cardRef({ slug }, card), title: card.title },
      })),
      next_cursor: more && last ? encodeCursor([last.run.id]) : null,
    };
  });

  app.get<Id>('/api/runs/:id', async (request) => {
    const run = service.get(request.params.id);
    const { card, project } = findCard(ctx, run.card_id);
    const knowledge = ctx.repos.runKnowledge.byRun(run.id)?.refs ?? [];
    let contextStale = false;
    try {
      assertRunKnowledgeCurrent(ctx, run.id, card);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      contextStale = true;
    }
    return {
      ...permissions(ctx, request.auth, project.id),
      knowledge,
      context_stale: contextStale,
      run: contextStale ? { ...run, prompt: '' } : run,
      card: { id: card.id, ref: cardRef(project, card), title: card.title },
    };
  });

  app.get<Id>('/api/cards/:id/runs', async (request) => {
    const { card } = findCard(ctx, request.params.id);
    let preview;
    let cost_error: string | undefined;
    try {
      const quote = service.preview(card);
      preview =
        request.auth?.kind === 'session' && request.auth.user.role === 'owner'
          ? quote
          : { ...quote, available_micros: null };
    } catch (error) {
      // A stale knowledge binding blocks the next start but must not hide earlier runs.
      if (!(error instanceof AppError) || !error.code.startsWith('planning.knowledge_'))
        throw error;
      cost_error = error.code.slice('planning.'.length);
    }
    const runs = ctx.repos.runs.listByCard(card.id);
    return {
      runs: runs.map(runSummary),
      runs_today: { used: countedToday(ctx, card.id, runs), limit: maxRunsPerCard(ctx) },
      last_failure: lastFailure(ctx, runs),
      ...(request.auth?.kind === 'session' &&
      request.auth.user.role === 'owner' &&
      card.kind === 'code'
        ? { capacity: service.codeCapacity(card) }
        : {}),
      waiting_for: openDependencies(ctx, card),
      cost: preview,
      cost_error,
    };
  });

  app.post<Id>(
    '/api/cards/:id/resolve-external',
    { config: { ownerOnly: true } },
    async (request, reply) => {
      const { card } = findCard(ctx, request.params.id);
      const input = parse(
        z.strictObject({
          operation_id: idSchema,
          performed: z.boolean(),
          reason: z.string().trim().min(8).max(500),
        }),
        request.body,
      );
      resolveExternal(
        ctx,
        card.id,
        input.operation_id,
        input.performed,
        input.reason,
        actorOf(request),
      );
      return reply.status(204).send();
    },
  );

  /** Starts a run by hand, independent of the column. */
  app.post<Id>('/api/cards/:id/criteria/suggest', async (request, reply) => {
    const { card } = findCard(ctx, request.params.id);
    const created = service.suggestCriteria(card.id, actorOf(request));
    return reply.status(201).send(created);
  });

  /** A second agent reads the latest result; commands on a runner are the owner's. */
  app.post<Id>(
    '/api/cards/:id/agent-review',
    { config: { ownerOnly: true } },
    async (request, reply) => {
      const { card } = findCard(ctx, request.params.id);
      return reply.status(201).send({ ref: reviewNow(ctx, service, card, actorOf(request)) });
    },
  );

  app.post<Id>('/api/cards/:id/runs', async (request, reply) => {
    const { card } = findCard(ctx, request.params.id);
    const { missing, waiting } = prerequisites(ctx, card);
    if (missing.length > 0) {
      recordBlockedStart(ctx, card);
      throw new AppError(409, 'runs.not_ready', `Unvollständig: Es fehlt ${missing.join(', ')}.`, {
        missing,
      });
    }
    if (waiting.length > 0) {
      recordBlockedStart(ctx, card);
      throw new AppError(409, 'runs.blocked_by', `Wartet auf ${waiting.join(', ')}.`, { waiting });
    }
    try {
      const run = service.enqueue(card.id, { actor: actorOf(request) });
      return reply.status(201).send({ run: runSummary(run) });
    } catch (error) {
      if (error instanceof AppError && error.code === 'runs.daily_limit')
        recordBlockedStart(ctx, card);
      throw error;
    }
  });

  app.post<Id>('/api/runs/:id/interrupt', { config: { ownerOnly: true } }, async (request) => ({
    run: runSummary(service.interrupt(request.params.id, actorOf(request))),
  }));
  app.post<Id>('/api/runs/:id/cancel', async (request) => ({
    run: runSummary(service.cancel(request.params.id, actorOf(request))),
  }));

  app.post<Id>('/api/runs/:id/retry', async (request, reply) => {
    const run = service.retry(request.params.id, actorOf(request));
    return reply.status(201).send({ run: runSummary(run) });
  });

  app.post<Id>('/api/runs/:id/rework', async (request, reply) => {
    const { feedback = '', comments } = parse(reworkSchema, request.body);
    const { id } = request.params;
    const order = comments.length
      ? lineRework(ctx, id, feedback, comments)
      : { prompt: feedback, comment: feedback };
    const run = service.rework(id, order.prompt, actorOf(request), order.comment);
    return reply.status(201).send({ run: runSummary(run) });
  });

  app.post<Id>('/api/runs/:id/input', async (request) => {
    const input = parse(textSchema, request.body);
    return {
      run: runSummary(service.answer(request.params.id, input.text, actorOf(request), input)),
    };
  });

  app.get<Id>('/api/runs/:id/events', async (request) => {
    const { after, limit } = parse(eventsSchema, request.query);
    const run = service.get(request.params.id);
    return { events: service.events(run.id, after).slice(0, limit) };
  });

  /** SSE: stored events after `after` (or `Last-Event-ID`), then live ones. */
  app.get<Id>('/api/runs/:id/stream', (request, reply) => {
    const lastId = request.headers['last-event-id'];
    const { after } = parse(eventsSchema, {
      after: lastId ?? (request.query as { after?: string }).after,
    });
    const run = service.get(request.params.id);
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    response.write(': connected\n\n');
    const close = () => response.end();
    const active = () => {
      if (response.writableEnded) return false;
      const auth = currentAuth(ctx, request.auth!);
      const card = ctx.repos.cards.get(run.card_id);
      if (card && visible(ctx, auth, card.project_id)) return true;
      close();
      return false;
    };
    const send = (event: RunEventRecord) =>
      response.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
    // Reading and subscribing happen in the same tick: nothing is missed or sent twice.
    // Access is checked again before every write: the account may lose it while the stream runs.
    if (active()) for (const event of service.events(run.id, after)) send(event);
    const unsubscribe = service.subscribe(run.id, (event) => {
      if (active()) send(event);
    });
    const heartbeat = setInterval(() => {
      if (active()) response.write(': ping\n\n');
    }, HEARTBEAT_MS);
    // A server shutdown ends the stream with a closing event; losing access just ends it.
    const closeForShutdown = () => {
      if (response.writableEnded) return;
      response.write('event: shutdown\ndata: {}\n\n');
      response.end();
    };
    streams.add(closeForShutdown);
    const release = ctx.live.watch(request.auth!, ctx, close);
    response.on('close', () => {
      release();
      streams.delete(closeForShutdown);
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.get('/api/automation', async () => automationState(ctx));

  // Raising limits or lifting the pause is for the logged-in owner, not for tokens.
  app.patch('/api/automation', { config: { ownerOnly: true } }, async (request) => {
    const patch = parse(automationPatchSchema, request.body);
    const { settings } = ctx.repos;
    if (patch.paused !== undefined) settings.setValue('automation_paused', patch.paused);
    if (patch.daily_budget_usd !== undefined) {
      settings.setValue('daily_budget_usd', patch.daily_budget_usd);
    }
    if (patch.max_parallel !== undefined) settings.setValue('max_parallel', patch.max_parallel);
    if (patch.max_runs_per_card_per_day !== undefined) {
      settings.setValue(RUNS_PER_CARD_KEY, patch.max_runs_per_card_per_day);
    }
    if (patch.max_turns_per_run !== undefined) {
      settings.setValue(MAX_TURNS_KEY, patch.max_turns_per_run);
    }
    if (patch.max_tokens_per_run !== undefined) {
      settings.setValue(MAX_TOKENS_KEY, patch.max_tokens_per_run);
    }
    ctx.repos.auditLog.create({
      actor: actorOf(request),
      action: 'automation.updated',
      target: null,
      details: patch,
    });
    runnerHub(ctx).wake();
    return automationState(ctx);
  });
};

export default runs;
