import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { idSchema } from '@werkbank/shared';
import { z } from 'zod';
import { actorOf } from '../auth/guard.ts';
import { projectRole } from '../auth/access.ts';
import { parse, notFound } from '../errors.ts';
import { denied, stale } from '../flows/http.ts';
import { inspect } from '../flows/links.ts';
import { message, compose, pending, settle, type Message } from '../flows/outbox.ts';

const owner = { config: { ownerOnly: true, rateLimit: { max: 60, timeWindow: '1 minute' } } };
const ref = z.strictObject({
  connection: idSchema,
  project: idSchema,
  key: z.string().trim().min(1).max(180),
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
    const data = parse(
      z.strictObject({
        type: z.enum(['slack', 'teams']),
        name: z.string().trim().min(1).max(80),
        secret: z.string().trim().min(8).max(4096),
      }),
      request.body,
    );
    return ctx.connections.create({ ...data, config: {} }, actorOf(request));
  });
  app.delete<{ Params: { id: string } }>('/api/flows/chat/:id', owner, async (request, reply) => {
    if (!['slack', 'teams'].includes(ctx.connections.get(request.params.id).type)) throw notFound();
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
    pending(ctx).filter((item) => !running.has(item.operation)),
  );
  app.post('/api/flows/reconcile', owner, async (request) => {
    const data = parse(z.strictObject({ operation: hash, performed: z.boolean() }), request.body);
    const key = 'flow.send.' + data.operation;
    if (running.has(data.operation) || ctx.repos.settings.findByKey(key)?.value !== 'pending')
      throw stale();
    settle(ctx, data.operation, data.performed);
    ctx.repos.auditLog.create({
      action: 'flow.reconciled',
      actor: actorOf(request),
      target: data.operation,
      details: { performed: data.performed },
    });
    return { state: data.performed ? 'done' : 'released' };
  });
};
export default flows;
