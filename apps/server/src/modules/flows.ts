import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { idSchema } from '@runlane/shared';
import { z } from 'zod';
import { actorOf, recheckAccess } from '../auth/guard.ts';
import { projectRole } from '../auth/access.ts';
import { parse, notFound } from '../errors.ts';
import {
  boundDiscord,
  discordTarget,
  discordToken,
  inspectDiscord,
  snowflake,
} from '../flows/discord.ts';
import { client, denied, stale } from '../flows/http.ts';
import { inspect } from '../flows/links.ts';
import { inspectAzure, savedAzure } from '../flows/azure.ts';
import { azureReviewInput } from '../flows/azure-input.ts';
import {
  message,
  compose,
  inbox,
  reconcile,
  reconcileInput,
  type Message,
} from '../flows/outbox.ts';

const owner = { config: { ownerOnly: true, rateLimit: { max: 60, timeWindow: '1 minute' } } };
const ref = z.strictObject({
  connection: idSchema,
  project: idSchema,
  key: z.string().trim().min(1).max(180),
  tab: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,180}$/)
    .optional(),
});
const hash = z.string().regex(/^[0-9a-f]{64}$/);

const flows: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
  function session(req: FastifyRequest) {
    if (req.auth?.kind !== 'session') throw denied();
    return req.auth.sessionId;
  }
  function alive(id: string) {
    const current = ctx.repos.sessions.get(id);
    if (
      !current ||
      current.expires_at <= new Date().toISOString() ||
      ctx.repos.access.identity(current.user_id)?.disabled
    )
      throw denied();
  }
  app.post('/api/flows/chat', owner, async (request) => {
    const name = z.string().trim().min(1).max(80);
    const data = parse(
      z.discriminatedUnion('type', [
        z.strictObject({
          type: z.enum(['slack', 'teams']),
          name,
          secret: z.string().trim().min(8).max(4096),
        }),
        z.strictObject({
          type: z.literal('discord'),
          name,
          secret: discordToken,
          target: discordTarget,
        }),
      ]),
      request.body,
    );
    if (data.type === 'discord') {
      alive(session(request));
      const { target, ...connection } = data;
      if (ctx.repos.projects.get(target.project)?.archived !== false) throw notFound();
      return ctx.connections.create(
        { ...connection, config: { ...target, replies: false } },
        actorOf(request),
      );
    }
    return ctx.connections.create({ ...data, config: {} }, actorOf(request));
  });
  app.post<{ Params: { id: string } }>('/api/flows/chat/:id/check', owner, async (request) => {
    const { thread } = parse(z.strictObject({ thread: snowflake }), request.body);
    const id = session(request);
    alive(id);
    const c = client(ctx, request.params.id, actorOf(request));
    const scope = boundDiscord(c);
    if (ctx.repos.projects.get(scope.project)?.archived !== false) throw notFound();
    const { bot: _bot, ...access } = await inspectDiscord(c, thread);
    recheckAccess(ctx, request);
    alive(id);
    if (ctx.repos.projects.get(scope.project)?.archived !== false) throw notFound();
    return access;
  });
  app.patch<{ Params: { id: string } }>('/api/flows/chat/:id', owner, async (request) => {
    const { replies } = parse(z.strictObject({ replies: z.boolean() }), request.body);
    alive(session(request));
    const c = client(ctx, request.params.id, actorOf(request));
    const scope = boundDiscord(c);
    if (replies && ctx.repos.projects.get(scope.project)?.archived !== false) throw notFound();
    return replies === scope.replies
      ? c.conn
      : ctx.connections.update(c.conn.id, { config: { ...scope, replies } }, actorOf(request));
  });
  app.delete<{ Params: { id: string } }>('/api/flows/chat/:id', owner, async (request, reply) => {
    if (!['slack', 'teams', 'discord'].includes(ctx.connections.get(request.params.id).type))
      throw notFound();
    ctx.connections.delete(request.params.id, actorOf(request));
    return reply.status(204).send();
  });
  app.post('/api/flows/preview', owner, async (request) => {
    const current = await inspect(ctx, actorOf(request), parse(ref, request.body));
    alive(session(request));
    return current.preview;
  });
  app.post('/api/flows/import', owner, async (request) => {
    const { token, replace, ...input } = parse(
      ref.extend({ token: hash, replace: z.boolean().default(false) }),
      request.body,
    );
    const current = await inspect(ctx, actorOf(request), input);
    alive(session(request));
    return current.apply(token, replace);
  });
  const azureCard = z.string().trim().min(1).max(128);
  app.post('/api/flows/azure/saved', owner, async (request) => {
    alive(session(request));
    const { card } = parse(z.strictObject({ card: azureCard }), request.body);
    return { evidence: savedAzure(ctx, card) };
  });
  app.post('/api/flows/azure/link', owner, async (request) => {
    const id = session(request);
    alive(id);
    const { card, token, ...input } = parse(
      azureReviewInput.extend({ card: azureCard, token: hash }),
      request.body,
    );
    const result = await inspectAzure(ctx, actorOf(request), card, input);
    recheckAccess(ctx, request);
    alive(id);
    return result.save(token);
  });
  app.post('/api/flows/azure/check', owner, async (request) => {
    const id = session(request);
    alive(id);
    const { card, ...input } = parse(azureReviewInput.extend({ card: azureCard }), request.body);
    const result = await inspectAzure(ctx, actorOf(request), card, input);
    recheckAccess(ctx, request);
    alive(id);
    return { ...result.evidence, token: result.token };
  });
  type Review = {
    owner: string;
    session: string;
    input: Message;
    preview: Awaited<ReturnType<typeof compose>>['preview'];
    expires: number;
  };
  const reviews = new Map<string, Review>();
  const running = new Set<string>();
  const cleanup = () => {
    for (const [id, r] of reviews) {
      const ownerSession = ctx.repos.sessions.get(r.session);
      if (
        r.expires <= Date.now() ||
        !ownerSession ||
        ownerSession.expires_at <= new Date().toISOString() ||
        ctx.repos.access.identity(ownerSession.user_id)?.disabled
      )
        reviews.delete(id);
    }
  };
  const timer = setInterval(cleanup, 60000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
  async function deliver(task: Awaited<ReturnType<typeof compose>>, actor: string) {
    const { operation } = task.preview;
    if (running.has(operation)) throw stale();
    running.add(operation);
    try {
      return await task.deliver(actor);
    } finally {
      running.delete(operation);
    }
  }
  app.post('/api/flows/draft', owner, async (request) => {
    const task = await compose(ctx, actorOf(request), parse(message, request.body));
    alive(session(request));
    return task.preview;
  });
  app.post('/api/flows/send', owner, async (request) => {
    const { hash: confirmed, ...input } = parse(message.extend({ hash }), request.body);
    const actor = actorOf(request);
    const task = await compose(ctx, actor, input);
    recheckAccess(ctx, request);
    alive(session(request));
    const { preview } = task;
    if (confirmed !== preview.hash || preview.state !== 'ready') throw stale();
    if (!preview.review) return deliver(task, actor);
    cleanup();
    if (reviews.size >= 200) throw stale();
    if (![...reviews.values()].some((r) => r.preview.hash === preview.hash)) {
      const id = randomUUID();
      reviews.set(id, {
        input,
        owner: actor,
        session: session(request),
        preview,
        expires: Date.now() + 900000,
      });
      ctx.repos.auditLog.create({
        action: 'flow.requested',
        actor,
        target: preview.project,
        details: { operation: preview.operation },
      });
    }
    return { state: 'review' };
  });
  const eligible = (request: FastifyRequest, r: Review) =>
    request.auth?.kind === 'session' &&
    actorOf(request) !== r.owner &&
    ['lead', 'reviewer'].includes(projectRole(ctx, request.auth, r.preview.project) ?? '') &&
    ctx.repos.users.get(r.owner.slice(5))?.role === 'owner';
  app.get('/api/flows/reviews', { config: { sessionOnly: true } }, async (request) => {
    cleanup();
    return [...reviews].flatMap(([id, r]) => (eligible(request, r) ? [{ id, ...r.preview }] : []));
  });
  app.post<{ Params: { id: string } }>(
    '/api/projects/:id/flow-review',
    { config: { sessionOnly: true } },
    async (request) => {
      const data = parse(
        z.strictObject({ id: z.uuid(), hash, approve: z.boolean() }),
        request.body,
      );
      cleanup();
      const r = reviews.get(data.id);
      if (
        !r ||
        request.params.id !== r.preview.project ||
        !eligible(request, r) ||
        r.preview.hash !== data.hash
      )
        throw denied();
      if (!data.approve) {
        reviews.delete(data.id);
        ctx.repos.auditLog.create({
          action: 'flow.denied',
          actor: actorOf(request),
          target: r.preview.project,
          details: { operation: r.preview.operation },
        });
        return { state: 'denied' };
      }
      const task = await compose(ctx, r.owner, r.input);
      recheckAccess(ctx, request);
      alive(session(request));
      alive(r.session);
      if (!eligible(request, r)) throw denied();
      if (reviews.get(data.id) !== r || r.expires <= Date.now() || task.preview.hash !== data.hash)
        throw stale();
      reviews.delete(data.id);
      return deliver(task, actorOf(request));
    },
  );
  app.get('/api/flows/pending', owner, async () =>
    inbox(ctx).filter((item) => !running.has(item.operation)),
  );
  app.post('/api/flows/reconcile', owner, async (request) => {
    const data = parse(reconcileInput, request.body);
    if (running.has(data.operation)) throw stale();
    return reconcile(ctx, actorOf(request), data, () => {
      recheckAccess(ctx, request);
      alive(session(request));
    });
  });
};
export default flows;
