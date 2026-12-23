import type { FastifyPluginAsync } from 'fastify';
import { retentionFor } from '../retention/service.ts';

const INTERVAL_MS = 24 * 3_600_000;

/**
 * Timer of the retention framework (HD-1): one pass after start and then daily, inside the
 * server process. Restart-safe: passes are idempotent and the periods come from the config.
 */
const retention: FastifyPluginAsync = async (app) => {
  const service = retentionFor(app.ctx, { log: app.log });
  let inflight: Promise<unknown> = Promise.resolve();
  const pass = () => {
    inflight = service.run().catch((err: unknown) => {
      app.log.error({ err }, 'Aufbewahrung: Durchlauf fehlgeschlagen.');
    });
  };
  const timer = setInterval(pass, INTERVAL_MS);
  timer.unref();
  app.addHook('onReady', async () => pass());
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await inflight;
  });
  // Dry run: counts per table, nothing is deleted.
  app.post('/api/retention/preview', { config: { ownerOnly: true } }, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { counts: service.preview() };
  });
};
export default retention;
