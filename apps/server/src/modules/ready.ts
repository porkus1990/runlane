import type { FastifyPluginAsync } from 'fastify';
import { authenticate } from '../auth/guard.ts';
import { safeEqual } from '../auth/tokens.ts';
import { runReadiness } from '../diagnostics/readiness.ts';

/**
 * Readiness, public like `/health` (it lives outside `/api/`, so the guard does not apply).
 * Anonymous callers only get the status; the checks, version and revision need an owner session
 * or the metrics token, because free space and versions help an attacker.
 */
const ready: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.get('/ready', async (request, reply) => {
    const report = await runReadiness(ctx);
    reply.header('Cache-Control', 'no-store').status(report.status === 'ok' ? 200 : 503);
    const header = request.headers.authorization ?? '';
    const byToken =
      ctx.config.metricsToken !== undefined &&
      safeEqual(header, 'Bearer ' + ctx.config.metricsToken);
    // A bearer header means a token caller; only cookie sessions count as the owner here.
    const auth = byToken || header ? null : authenticate(ctx, request);
    const owner = auth?.kind === 'session' && auth.user.role === 'owner';
    return byToken || owner ? report : { status: report.status };
  });
};

export default ready;
