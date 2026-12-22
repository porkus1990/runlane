import type { FastifyPluginAsync } from 'fastify';
import { actorOf } from '../auth/guard.ts';
import {
  createEndpoint,
  deleteEndpoint,
  deliveryHistory,
  deliveryWorker,
  endpointInput,
  enqueueDelivery,
  incomingPath,
  listEndpoints,
  receive,
  replay,
} from '../automation/webhooks.ts';
import { parse } from '../errors.ts';

const owner = { ownerOnly: true, sessionOnly: true };
type ById = { Params: { id: string } };

const automationWebhooks: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const worker = deliveryWorker(ctx);
  const log = (error: unknown) => app.log.warn(ctx.redactor.redact((error as Error).message));
  const tick = () => void worker.tick().catch(log);
  const withUrl = (endpoint: ReturnType<typeof listEndpoints>[number]) => ({
    ...endpoint,
    ...(endpoint.direction === 'inbound'
      ? { url: ctx.config.publicUrl.replace(/\/+$/, '') + incomingPath(endpoint.id) }
      : {}),
  });
  app.get('/api/automation/webhooks', { config: owner }, async () => ({
    endpoints: listEndpoints(ctx).map(withUrl),
  }));
  app.post('/api/automation/webhooks', { config: owner }, async (request, reply) => {
    const { endpoint, secret } = createEndpoint(
      ctx,
      actorOf(request),
      parse(endpointInput, request.body),
    );
    reply.header('Cache-Control', 'no-store');
    return reply.status(201).send({ endpoint: withUrl(endpoint), secret });
  });
  app.delete<ById>('/api/automation/webhooks/:id', { config: owner }, async (request, reply) => {
    deleteEndpoint(ctx, actorOf(request), request.params.id);
    return reply.status(204).send();
  });
  app.get('/api/automation/webhook-deliveries', { config: owner }, async () => ({
    deliveries: deliveryHistory(ctx),
  }));
  app.post<ById>(
    '/api/automation/webhook-deliveries/:id/retry',
    { config: owner },
    async (request, reply) => {
      replay(ctx, actorOf(request), request.params.id);
      tick();
      return reply.status(202).send();
    },
  );
  await app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) =>
      done(null, body),
    );
    raw.post<ById>(
      incomingPath(':id'),
      {
        config: { public: true, rateLimit: { max: 120, timeWindow: '1 minute' } },
        bodyLimit: 64 * 1024,
      },
      async (request, reply) => {
        const result = receive(
          ctx,
          request.params.id,
          request.headers,
          Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
        );
        return reply.status(202).send(result);
      },
    );
  });

  let timer: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | undefined;
  app.addHook('onReady', async () => {
    unsubscribe = ctx.events.subscribe({
      close: () => {},
      send: (event) => {
        try {
          enqueueDelivery(ctx, event);
        } catch (error) {
          log(error);
        }
      },
    });
    timer = setInterval(tick, 5_000);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    unsubscribe?.();
    await worker.idle().catch(log);
  });
};

export default automationWebhooks;
