import { indexExisting } from '../automation/source-evidence.ts';
import { pollFeedback } from '../automation/feedback.ts';
import type { FastifyPluginAsync } from 'fastify';
import { actorOf, recheckAccess } from '../auth/guard.ts';
import { findProject } from '../board/common.ts';
import { parse } from '../errors.ts';
import { commissionSource } from '../automation/service.ts';
import {
  activateSentry,
  pollSentry,
  revokeSentry,
  sentryStatus,
  sentryWatchInput,
} from '../automation/sources.ts';

const route = '/api/projects/:id/automation/sentry';
const owner = {
  config: { ownerOnly: true, sessionOnly: true, rateLimit: { max: 60, timeWindow: '1 minute' } },
};
type ByProject = { Params: { id: string } };

const sources: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.get<ByProject>(route, owner, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return sentryStatus(ctx, findProject(ctx, request.params.id).id);
  });
  app.post<ByProject>(route, owner, async (request, reply) => {
    const project = findProject(ctx, request.params.id);
    const result = await activateSentry(
      ctx,
      project.id,
      actorOf(request),
      parse(sentryWatchInput, request.body),
      () => recheckAccess(ctx, request),
    );
    return reply.status(201).send(result);
  });
  app.delete<{ Params: { id: string; watchId: string } }>(
    route + '/:watchId',
    owner,
    async (request, reply) => {
      const project = findProject(ctx, request.params.id);
      revokeSentry(ctx, project.id, actorOf(request), request.params.watchId);
      return reply.status(204).send();
    },
  );

  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let pending: Promise<void> | undefined;
  let cursor: number | null = 0;
  const backfill = () => {
    if (cursor !== null) cursor = indexExisting(ctx, cursor);
  };
  const tick = () => {
    if (!pending && !controller.signal.aborted) {
      pending = Promise.allSettled([
        Promise.resolve().then(backfill),
        pollSentry(ctx, commissionSource, controller.signal),
        pollFeedback(ctx, controller.signal),
      ])
        .then((results) => {
          if (results.some((result) => result.status === 'rejected'))
            app.log.warn('Source polling failed');
        })
        .finally(() => {
          pending = undefined;
        });
    }
  };
  app.addHook('onReady', async () => {
    backfill();
    timer = setInterval(tick, 30_000);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    controller.abort();
    await pending;
  });
};
export default sources;
