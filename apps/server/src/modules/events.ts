/** Live updates as server-sent events. Every event is a `message` with a `ServerEvent` as data. */
import { projectFor, visible } from '../auth/access.ts';
import { currentAuth } from '../auth/guard.ts';
import type { FastifyPluginAsync } from 'fastify';
import { sseWrite } from '../sse.ts';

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
    const active = () => {
      if (response.writableEnded) return null;
      const auth = currentAuth(app.ctx, request.auth!);
      if (!auth) response.end();
      return auth;
    };
    const heartbeat = setInterval(() => {
      if (active()) sseWrite(response, ': ping\n\n');
    }, HEARTBEAT_MS);
    const unsubscribe = app.ctx.events.subscribe({
      send: (event) => {
        // Access is checked again for every event: the account may have lost it meanwhile.
        const auth = active();
        if (!auth || !visible(app.ctx, auth, event.project_id)) return;
        const data = event.data as { project?: { id: string; defaults: object } } | null;
        const shown = data?.project
          ? {
              ...event,
              data: { ...data, project: projectFor(app.ctx, auth, data.project) },
            }
          : event;
        sseWrite(response, `data: ${JSON.stringify(shown)}\n\n`);
      },
      close: () => {
        // Final event so that clients reconnect to the next instance instead of reporting an error.
        if (response.writableEnded) return;
        response.write('event: shutdown\ndata: {}\n\n');
        response.end();
      },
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
