import type { FastifyPluginAsync, RouteShorthandOptions } from 'fastify';
import { exportDiagnostics, readDiagnostics } from '../diagnostics/report.ts';
import { AppError } from '../errors.ts';

const diagnostics: FastifyPluginAsync = async (app) => {
  const limit = app.rateLimit({ max: 20, timeWindow: '1 minute' });
  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  const owner = {
    config: { ownerOnly: true },
    preHandler: async (request, reply) => limit.call(app, request, reply),
  } satisfies RouteShorthandOptions;

  app.get('/api/diagnostics', owner, async () => {
    try {
      return await readDiagnostics(app.ctx);
    } catch {
      throw new AppError(500, 'common.internal', 'Interner Fehler.');
    }
  });
  app.get('/api/diagnostics/export', owner, async () => {
    try {
      return exportDiagnostics(await readDiagnostics(app.ctx));
    } catch {
      throw new AppError(500, 'common.internal', 'Interner Fehler.');
    }
  });
};

export default diagnostics;
