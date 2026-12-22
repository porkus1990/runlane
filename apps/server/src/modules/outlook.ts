import { newId } from '@werkbank/db';
import { idSchema } from '@werkbank/shared';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf, recheckAccess } from '../auth/guard.ts';
import { parse } from '../errors.ts';
import { denied, digest, stale } from '../flows/http.ts';
import { calendarWindow, listMail, outlookClient, range } from '../graph/outlook.ts';
import {
  actionInput,
  outlookCapabilities,
  pending,
  planOutlook,
  savedDrafts,
} from '../graph/outlook-actions.ts';

const owner = {
  config: { ownerOnly: true, sessionOnly: true, rateLimit: { max: 30, timeWindow: '1 minute' } },
};
const prefix = '/api/flows/outlook';

const outlook: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });
  function session(request: FastifyRequest) {
    recheckAccess(ctx, request);
    if (request.auth?.kind !== 'session' || request.auth.user.role !== 'owner') throw denied();
    return request.auth.sessionId;
  }
  app.get(`${prefix}/capabilities`, owner, async (request) => {
    session(request);
    return outlookCapabilities;
  });
  app.post(`${prefix}/read`, owner, async (request) => {
    session(request);
    const input = parse(
      z.discriminatedUnion('service', [
        z.strictObject({ connection: idSchema, service: z.literal('mail') }),
        z.strictObject({ connection: idSchema, service: z.literal('calendar'), range }),
      ]),
      request.body,
    );
    const c = outlookClient(ctx, input.connection, actorOf(request), input.service);
    const results =
      input.service === 'mail' ? await listMail(c) : await calendarWindow(c, input.range);
    session(request);
    c.fresh();
    return {
      items: ctx.redactor.redactDeep(results.value),
      ...(input.service === 'mail' &&
        ctx.connections.get(input.connection).scopes.includes('Mail.ReadWrite') && {
          drafts: savedDrafts(ctx, input.connection, actorOf(request)),
        }),
      truncated: !!results['@odata.nextLink'],
      pending: !!pending(ctx, c.account),
    };
  });

  const reviews = new Map<
    string,
    { id: string; actor: string; stamp: string; input: string; expires: number }
  >();
  const inFlight = new Set<string>();
  const clean = () => {
    for (const [key, review] of reviews) if (review.expires <= Date.now()) reviews.delete(key);
  };
  const timer = setInterval(clean, 60_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
  app.post(`${prefix}/preview`, owner, async (request) => {
    const key = session(request);
    if (inFlight.has(key)) throw stale();
    inFlight.add(key);
    try {
      reviews.delete(key);
      clean();
      const actor = actorOf(request);
      const input = parse(actionInput, request.body);
      const planned = await planOutlook(ctx, actor, input, () => {
        session(request);
      });
      if (reviews.size >= 300 || session(request) !== key) throw stale();
      const review = {
        id: newId(),
        actor,
        stamp: planned.stamp,
        input: digest(input),
        expires: Date.now() + 5 * 60_000,
      };
      reviews.set(key, review);
      return {
        id: review.id,
        expiresAt: new Date(review.expires).toISOString(),
        ...planned.preview,
      };
    } finally {
      inFlight.delete(key);
    }
  });
  app.post(`${prefix}/confirm`, owner, async (request) => {
    const key = session(request);
    const actor = actorOf(request);
    const { id, input } = parse(z.strictObject({ id: idSchema, input: actionInput }), request.body);
    const review = reviews.get(key);
    if (
      inFlight.has(key) ||
      !review ||
      review.id !== id ||
      review.actor !== actor ||
      review.expires <= Date.now()
    )
      throw stale();
    reviews.delete(key);
    if (digest(input) !== review.input) throw stale();
    inFlight.add(key);
    try {
      const assertAccess = () => {
        if (
          session(request) !== key ||
          actorOf(request) !== review.actor ||
          review.expires <= Date.now()
        )
          throw stale();
      };
      const planned = await planOutlook(ctx, actor, input, assertAccess);
      if (planned.stamp !== review.stamp) throw stale();
      assertAccess();
      return await planned.execute();
    } finally {
      inFlight.delete(key);
    }
  });
};

export default outlook;
