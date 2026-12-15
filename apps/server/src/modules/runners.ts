/** Runner connections (PLAN 6.1) and the list of registered runners. */
import type { FastifyPluginAsync } from 'fastify';
import { RUNNER_WS_PATH } from '@werkbank/runner-core';
import { AppError } from '../errors.ts';
import { runnerHub } from '../runners/hub.ts';
import { socketConnection } from '../runners/socket.ts';

const runners: FastifyPluginAsync = async (app) => {
  const hub = runnerHub(app.ctx);

  app.get('/api/runners', async () => ({ runners: app.ctx.repos.runners.list() }));

  app.get(
    RUNNER_WS_PATH,
    {
      websocket: true,
      config: { scopes: ['runner'] },
      // A logged-in browser passes the guard, but only a token can be a runner.
      preValidation: async (request) => {
        if (request.auth?.kind !== 'token') {
          throw new AppError(403, 'runners.token_required', 'Runner brauchen ein API-Token.');
        }
      },
    },
    (socket, request) => {
      if (request.auth?.kind !== 'token') return socket.close(1008);
      const release = app.ctx.live.watch(request.auth, app.ctx, () => socket.close(1008));
      socket.once('close', release);
      hub.accept(socketConnection(socket), { kind: 'remote', token: request.auth.token });
    },
  );

  app.addHook('onReady', async () => hub.start({ log: (message) => app.log.warn(message) }));
  app.addHook('preClose', async () => hub.close());
};

export default runners;
