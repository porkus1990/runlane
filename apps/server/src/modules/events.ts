/** Live updates as server-sent events. Every event is a `message` with a `ServerEvent` as data. */
import { visible } from '../auth/access.ts';
import type { FastifyPluginAsync } from 'fastify';

const HEARTBEAT_MS = 25_000;

const events: FastifyPluginAsync = async (app) => {
  app.get('/api/events', (request, reply) => {
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    response.write(': connected\n\n');
    const heartbeat = setInterval(() => response.write(': ping\n\n'), HEARTBEAT_MS);
    const unsubscribe = app.ctx.events.subscribe({
      send: (event) =>
        visible(app.ctx, request.auth, event.project_id) &&
        response.write(`data: ${JSON.stringify(event)}\n\n`),
      close: () => response.end(),
    });
    const release = app.ctx.live.watch(request.auth!, app.ctx, () => response.end());
    response.on('close', () => {
      release();
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.addHook('preClose', async () => app.ctx.events.closeAll());
};

export default events;
