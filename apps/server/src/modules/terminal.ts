/**
 * WebSocket of the web terminal (AP 5.2). Only the logged-in owner: no API, runner or run token, and
 * the page must come from this server (a WebSocket is not covered by the same-origin policy). Input
 * is a few fixed actions (`terminalControlSchema`), never raw keys.
 */
import type { WebSocket } from '@fastify/websocket';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { terminalControlSchema } from '@werkbank/runner-core';
import { isFinalStatus } from '@werkbank/shared';
import { actorOf, currentAuth } from '../auth/guard.ts';
import { AppError } from '../errors.ts';
import { runnerHub } from '../runners/hub.ts';
import { runService } from '../runs/service.ts';

const MAX_CLIENT_MESSAGE = 100_000;
/** A viewer this far behind is dropped; it reconnects and gets the history. */
const MAX_BUFFERED = 8 * 1024 * 1024;
const SESSION_CHECK_MS = 15_000;

type Id = { Params: { id: string } };

const terminal: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const hub = runnerHub(ctx);
  const service = runService(ctx);

  const sameOrigin = (request: FastifyRequest) => {
    const { origin, host } = request.headers;
    if (!origin || !URL.canParse(origin)) return false;
    return new URL(origin).host === host || origin === new URL(ctx.config.publicUrl).origin;
  };

  app.get<Id>(
    '/api/runs/:id/terminal',
    {
      websocket: true,
      config: { ownerOnly: true },
      preValidation: async (request) => {
        if (request.auth?.kind !== 'session') {
          throw new AppError(403, 'auth.forbidden', 'Keine Berechtigung.');
        }
        if (!sameOrigin(request)) {
          throw new AppError(403, 'auth.bad_origin', 'Anfrage von fremder Herkunft abgelehnt.');
        }
        const run = service.get(request.params.id);
        if (isFinalStatus(run.status)) {
          throw new AppError(409, 'runs.not_active', 'Der Lauf ist schon beendet.');
        }
      },
    },
    (socket: WebSocket, request) => {
      const auth = request.auth;
      if (auth?.kind !== 'session') return socket.close(1008);
      const release = ctx.live.watch(auth, ctx, () => socket.close(1008));
      socket.once('close', release);
      const runId = request.params.id;
      const audit = (action: string) =>
        ctx.repos.auditLog.create({
          actor: actorOf(request),
          action,
          target: runId,
          details: {},
        });
      /** Logging out ends the terminal as well. */
      const loggedIn = () => {
        const current = currentAuth(ctx, auth);
        if (current?.kind === 'session' && current.user.role === 'owner') return true;
        socket.close(1008);
        return false;
      };

      audit('terminal.opened');
      const unwatch = hub.terminals.watch(runId, (update) => {
        if (socket.bufferedAmount > MAX_BUFFERED) return socket.terminate();
        if (socket.readyState === socket.OPEN && loggedIn()) socket.send(JSON.stringify(update));
      });
      const check = setInterval(loggedIn, SESSION_CHECK_MS);
      check.unref();
      socket.on('error', () => socket.terminate());
      socket.on('close', () => {
        clearInterval(check);
        unwatch();
      });
      socket.on('message', (data) => {
        const text = String(data);
        if (text.length > MAX_CLIENT_MESSAGE) return socket.close(1009);
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          return socket.close(1003);
        }
        const parsed = terminalControlSchema.safeParse(json);
        if (!parsed.success) return socket.close(1003);
        if (!loggedIn()) return;
        if (!hub.terminalControl(runId, parsed.data)) return;
        if (parsed.data.type === 'takeover') audit('terminal.taken_over');
        if (parsed.data.type === 'release') audit('terminal.released');
      });
    },
  );
};

export default terminal;
