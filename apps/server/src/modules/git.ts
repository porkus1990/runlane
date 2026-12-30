import { allowsClosure } from '../automation/store.ts';
import { ownedCard } from '../automation/owner.ts';
/** Pull request status: webhook endpoint and polling fallback every 5 minutes (PLAN 6.5, 8.1). */
import { repairCi, repairConflict } from '../runs/repair.ts';
import { warnLog } from '../log.ts';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf, recheckAccess } from '../auth/guard.ts';
import { moveCard } from '../board/cards.ts';
import { findCard } from '../board/common.ts';
import { NOT_COMPLETED } from '../runs/common.ts';
import { runService } from '../runs/service.ts';
import { AppError, parse } from '../errors.ts';
import { gitService } from '../git/service.ts';
import type { RunSummary } from '../runs/service.ts';

export const PR_POLL_MS = 5 * 60_000;

type ById = { Params: { id: string } };

const webhookSchema = z.object({
  signing_token: z
    .string()
    .trim()
    .regex(/^whsec_[A-Za-z0-9+/]{16,}={0,2}$/)
    .optional(),
});

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const git: FastifyPluginAsync = async (app) => {
  const service = gitService(app.ctx);
  service.setLog(warnLog(app.log));
  const sync = (filter = {}) =>
    void service.sync(filter).catch((error: Error) => {
      app.log.warn({ err: error }, 'PR-Abgleich fehlgeschlagen');
    });

  service.onWebhookSync = (filters) => {
    for (const filter of filters) sync(filter);
  };
  app.addHook('onClose', async () => service.close());

  // The signature covers the raw bytes. The parser is local to this module.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

  app.post<{ Params: { provider: string; id: string } }>(
    '/api/webhooks/:provider/:id',
    {
      config: { public: true, rateLimit: { max: 600, timeWindow: '1 minute' } },
      bodyLimit: 10 * 1024 * 1024,
    },
    async (request, reply) => {
      const { filters, coalesced } = service.webhook(request.params.provider, request.params.id, {
        headers: request.headers,
        body: Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
      });
      for (const filter of filters) sync(filter);
      return reply.status(202).send({ accepted: filters.length > 0 || coalesced });
    },
  );

  /**
   * Returns the address and the secret to enter at the host; the secret is shown only now.
   * GitLab's signing token is generated there and sent here as `signing_token`.
   */
  app.post<ById>(
    '/api/connections/:id/webhook',
    { config: { ownerOnly: true } },
    async (request, reply) => {
      // The body parser of this module hands over raw bytes.
      const raw = Buffer.isBuffer(request.body) ? request.body.toString() : '';
      const { signing_token } = raw ? parse(webhookSchema, json(raw)) : {};
      const { path, secret } = service.createWebhook(
        request.params.id,
        actorOf(request),
        signing_token,
      );
      return reply.status(201).send({ url: `${app.ctx.config.publicUrl}${path}`, secret });
    },
  );

  app.post('/api/pull-requests/sync', async (_request, reply) => {
    await service.sync();
    return reply.status(204).send();
  });

  const mergeRoute = '/api/cards/:id/pull-request/merge';
  const owner = { config: { ownerOnly: true } };
  const reviewRoute = '/api/cards/:id/pull-request/review';
  app.get<ById>(reviewRoute, owner, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const review = await service.mergeCardPr(request.params.id, actorOf(request), undefined, {
      action: 'read',
      images: true,
    });
    recheckAccess(app.ctx, request);
    return review;
  });
  app.post<ById>(reviewRoute, owner, async (request, reply) => {
    const data = parse(
      z.strictObject({
        sha: z.string().min(1),
        url: z.string().url(),
        body: z.string().trim().min(1).max(20000),
      }),
      Buffer.isBuffer(request.body) ? json(request.body.toString()) : null,
    );
    await service.mergeCardPr(request.params.id, actorOf(request), undefined, {
      action: 'comment',
      ...data,
    });
    return reply.status(204).send();
  });
  app.get<ById>(mergeRoute, owner, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return service.mergeCardPr(request.params.id, actorOf(request));
  });
  // Acceptance records a reviewed revision locally. It never merges or posts to GitHub.
  app.post<ById>('/api/cards/:id/pull-request/accept', owner, async (request, reply) => {
    const target = parse(
      z.strictObject({
        sha: z.string().min(1),
        base: z.string().min(1),
        url: z.string().url(),
        checks: z.enum(['success', 'none', 'not_run']),
        acceptance: z.string().default(''),
      }),
      Buffer.isBuffer(request.body) ? json(request.body.toString()) : null,
    );
    const actor = actorOf(request);
    const { id } = request.params;
    const reviewed = await service.mergeCardPr(id, actor, undefined, { action: 'read' });
    const { card, project } = findCard(app.ctx, id);
    if (
      !reviewed ||
      reviewed.sha !== target.sha ||
      card.acceptance !== target.acceptance ||
      reviewed.base !== target.base ||
      reviewed.checks !== target.checks ||
      reviewed.url !== target.url ||
      card.pr?.url !== target.url ||
      card.pr.state !== 'open' ||
      project.archived ||
      card.archived
    )
      throw new AppError(409, 'git.pr_changed', 'PR geändert. Bitte erneut prüfen.');
    if (reviewed.checks === 'none' && project.defaults.require_pr_checks !== false)
      throw new AppError(409, 'git.checks_required', 'Erfolgreiche GitHub-Checks erforderlich.');
    // GitHub never started the checks: then the tests of the run that made this commit have to be green.
    if (reviewed.checks === 'not_run' && !reviewed.tested)
      throw new AppError(409, 'git.checks_required', 'Erfolgreiche GitHub-Checks erforderlich.');
    if (runService(app.ctx).openRun(card.id))
      throw new AppError(409, 'runs.active', 'Ein Lauf ist noch aktiv.');
    const done = app.ctx.repos.columns
      .listByProject(project.id)
      .find((c) => c.role === 'done' && c.trigger?.on_enter !== 'start_run');
    if (!done)
      throw new AppError(409, 'board.no_done', 'Keine Abschlussspalte ohne Automatik vorhanden.');
    if (card.column_id !== done.id || !allowsClosure(app.ctx, card.id)) {
      if (allowsClosure(app.ctx, card.id))
        moveCard(app.ctx, card.id, { column_id: done.id }, actor);
      app.ctx.repos.cardEvents.create({
        card_id: card.id,
        actor,
        type: 'accepted',
        payload: {
          sha: target.sha,
          number: card.pr.number,
          base: target.base,
          checks: target.checks,
          acceptance: card.acceptance,
        },
      });
      app.ctx.repos.auditLog.create({
        actor,
        action: 'git.accepted',
        target: card.id,
        details: {
          sha: target.sha,
          number: card.pr.number,
          base: target.base,
          checks: target.checks,
        },
      });
    }
    return reply.status(204).send();
  });

  app.post<ById>(mergeRoute, owner, async (request, reply) => {
    const body = Buffer.isBuffer(request.body) ? json(request.body.toString()) : null;
    const confirmation = parse(
      z.strictObject({
        url: z.string().url(),
        sha: z.string().min(1),
        base: z.string().min(1),
        checks: z.enum(['success', 'none', 'not_run']),
        method: z.enum(['merge', 'squash', 'rebase']),
        acceptance: z.string().optional(),
        unchecked: z.literal(true).optional(),
      }),
      body,
    );
    const { card } = findCard(app.ctx, request.params.id);
    // With an order the merge cancels what still runs; otherwise a run is in the way.
    if (
      confirmation.acceptance !== undefined &&
      !ownedCard(app.ctx, card) &&
      runService(app.ctx).openRun(card.id)
    )
      throw new AppError(409, 'runs.active', 'Ein Lauf ist noch aktiv.');
    await service.mergeCardPr(request.params.id, actorOf(request), confirmation);
    return reply.status(204).send();
  });

  let timer: NodeJS.Timeout | null = null;
  let unsubscribe = () => {};
  service.onCiFailure = (cardId, head, failed) => {
    try {
      repairCi(app.ctx, runService(app.ctx), cardId, head, failed);
    } catch (error) {
      app.log.warn({ err: error }, 'CI-Nacharbeit nicht gestartet');
    }
  };
  service.onConflict = (cardId, runId, base) => {
    const card = app.ctx.repos.cards.get(cardId);
    const run = app.ctx.repos.runs.listByCard(cardId).at(-1);
    if (!card || run?.id !== runId) return false;
    return repairConflict(app.ctx, runService(app.ctx), card, run, base);
  };
  app.addHook('onReady', async () => {
    unsubscribe = app.ctx.events.subscribe({
      close: () => {},
      send: (event) => {
        if (event.type !== 'run.updated') return;
        const { run } = event.data as { run: RunSummary };
        if (run.status !== 'succeeded' && run.exit_reason !== NOT_COMPLETED) return;
        // After the run service has finished its own bookkeeping.
        queueMicrotask(() => {
          try {
            service.recordRunResult(run.card_id, run.id, run.result);
          } catch (error) {
            app.log.warn({ err: error }, 'PR nicht übernommen');
          }
        });
      },
    });
    try {
      service.adoptMissed();
    } catch (error) {
      app.log.warn({ err: error }, 'PR nicht übernommen');
    }
    timer = setInterval(() => sync(), PR_POLL_MS);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
    unsubscribe();
  });
};

export default git;
