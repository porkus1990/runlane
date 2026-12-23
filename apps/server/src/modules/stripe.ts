import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { idSchema } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { stripeSecret } from '../connections/selected.ts';
import { parse } from '../errors.ts';
import { denied, digest, invalid, revision, stale } from '../flows/http.ts';
import { inspect } from '../flows/links.ts';

const payload = z.object({
  id: z.string().regex(/^evt_[a-zA-Z0-9]{1,100}$/),
  object: z.literal('event'),
  type: z.enum(['invoice.payment_failed', 'invoice.payment_succeeded', 'invoice.paid']),
  livemode: z.literal(false),
  account: z.string().optional(),
  data: z.object({
    object: z.object({
      object: z.literal('invoice'),
      livemode: z.literal(false),
      id: z.string().regex(/^in_[A-Za-z0-9]{1,80}$/),
    }),
  }),
});
function verify(signature: unknown, body: Buffer, secret: string) {
  if (typeof signature !== 'string' || signature.length > 1024) throw denied();
  const parts = signature.split(',').map((p) => p.trim());
  const dates = parts.filter((p) => /^t=\d{10}$/.test(p));
  const ts = dates[0]?.slice(2);
  if (dates.length !== 1 || !ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw denied();
  const expected = createHmac('sha256', secret)
    .update(ts + '.')
    .update(body)
    .digest();
  if (
    !parts.some(
      (part) =>
        /^v1=[a-f0-9]{64}$/.test(part) &&
        timingSafeEqual(Buffer.from(part.slice(3), 'hex'), expected),
    )
  )
    throw denied();
  try {
    return payload.parse(JSON.parse(body.toString('utf8')));
  } catch {
    throw invalid();
  }
}

/** Stripe resends events for up to 30 days; the mark is kept well beyond that. */
export const STRIPE_EVENT_DAYS = 90;

const stripe: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const hookKey = (id: string) => 'stripe.hook.' + id;
  type ById = { Params: { id: string } };
  const owner = { config: { ownerOnly: true, sessionOnly: true } };
  const getStripe = (id: string) => {
    const conn = ctx.connections.get(id);
    if (conn.type !== 'stripe') throw denied();
    return conn;
  };
  app.post<ById>('/api/stripe/:id/hook', owner, async (request) => {
    const { id } = request.params;
    const actor = actorOf(request);
    getStripe(id);
    const { project, signing } = parse(
      z.strictObject({
        project: idSchema,
        signing: z.string().regex(/^whsec_[A-Za-z0-9]{8,512}$/),
      }),
      request.body,
    );
    if (ctx.repos.projects.get(project)?.archived !== false) throw invalid();
    const { key } = stripeSecret(
      ctx.connections.getSecret(id, { actor, purpose: 'stripe.configure' }),
    );
    ctx.db.transaction(
      () => {
        ctx.connections.update(id, { secret: key + ':' + signing }, actor);
        ctx.repos.settings.setValue(hookKey(id), { project, stamp: revision(ctx, id) });
        ctx.repos.auditLog.create({
          action: 'stripe.enabled',
          actor,
          target: id,
          details: { project },
        });
      },
      { behavior: 'immediate' },
    );
    return { enabled: true };
  });
  app.delete<ById>('/api/stripe/:id/hook', owner, async (request, reply) => {
    const { id } = request.params;
    const actor = actorOf(request);
    getStripe(id);
    const { key } = stripeSecret(
      ctx.connections.getSecret(id, { actor, purpose: 'stripe.disable' }),
    );
    ctx.db.transaction(
      () => {
        ctx.connections.update(id, { secret: key }, actor);
        ctx.repos.settings.setValue(hookKey(id), false);
        ctx.repos.auditLog.create({ action: 'stripe.disabled', actor, target: id, details: {} });
      },
      { behavior: 'immediate' },
    );
    return reply.status(204).send();
  });
  await app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) =>
      done(null, body),
    );
    raw.post<ById>(
      '/api/stripe/:id/events',
      {
        config: { public: true, rateLimit: { max: 90, timeWindow: '1 minute' } },
        bodyLimit: 256 * 1024,
      },
      async (request, reply) => {
        const { id } = request.params;
        const conn = getStripe(id);
        const config = z
          .object({ project: idSchema, stamp: z.string() })
          .safeParse(ctx.repos.settings.findByKey(hookKey(id))?.value).data;
        if (!config || revision(ctx, id) !== config.stamp || !Buffer.isBuffer(request.body))
          throw denied();
        const { signing } = stripeSecret(
          ctx.connections.getSecret(id, { actor: 'system', purpose: 'stripe.verify' }),
        );
        if (!signing) throw denied();
        const event = verify(request.headers['stripe-signature'], request.body, signing);
        if (event.account && event.account !== conn.config['scope']) throw denied();
        const eventKey = 'stripe.event.' + digest([conn.config['scope'], config.project, event.id]);
        const seen = () => !!ctx.repos.eventMarks.findByKey(eventKey);
        if (!seen()) {
          // Never trust a webhook's amount or status. Read the invoice again using the pinned test account.
          const task = await inspect(ctx, 'system', {
            connection: id,
            project: config.project,
            key: event.data.object.id,
          });
          ctx.db.transaction(
            () => {
              if (seen()) return;
              if (revision(ctx, id) !== config.stamp || task.preview.conflict) throw stale();
              task.apply(task.preview.token);
              ctx.repos.eventMarks.add(eventKey, true, STRIPE_EVENT_DAYS);
            },
            { behavior: 'immediate' },
          );
        }
        return reply.status(204).send();
      },
    );
  });
};
export default stripe;
