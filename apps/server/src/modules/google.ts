/** Connecting Google accounts (PLAN 8.3) and handing access tokens to the gateway of a run. */
import { randomBytes } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth/guard.ts';
import { revision } from '../flows/http.ts';
import {
  authorizationUrl,
  createPkce,
  DRIVE_SCOPE,
  includesDocuments,
} from '../connections/google.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { pluginService } from '../plugins/runtime.ts';
import { pluginTokens, TOKEN_PATH } from '../plugins/tokens.ts';

export const CALLBACK_PATH = '/api/google/callback';
const STATE_TTL = 10 * 60_000;

const config = { ownerOnly: true };

interface Pending {
  connectionId: string;
  stamp: string;
  sessionId: string;
  verifier: string;
  scopes: string[];
  expires: number;
}

const google: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const redirectUri = `${ctx.config.publicUrl}${CALLBACK_PATH}`;
  const pending = new Map<string, Pending>();

  /** What the enabled plugins ask for, collected (PLAN 8.3). */
  const requiredScopes = () => [
    ...new Set(
      pluginService(ctx)
        .list()
        .filter((plugin) => plugin.enabled && !plugin.problem)
        .flatMap((plugin) => plugin.description?.connections ?? [])
        .filter((connection) => connection.type === 'google')
        .flatMap((connection) => connection.scopes ?? []),
    ),
  ];

  app.get('/api/google', { config }, async () => ({
    redirect_uri: redirectUri,
    scopes: requiredScopes().filter((scope) => !includesDocuments([scope])),
  }));

  app.post<{ Params: { id: string } }>(
    '/api/connections/:id/google/authorize',
    { config },
    async (request) => {
      const connection = ctx.connections.get(request.params.id);
      const clientId = connection.config['client_id'];
      if (connection.type !== 'google' || request.auth?.kind !== 'session') throw notFound();
      if (typeof clientId !== 'string' || !clientId) {
        throw new AppError(409, 'google.no_client_id', 'Für diese Verbindung fehlt die Client-ID.');
      }
      const drive = parse(z.object({ drive: z.boolean().optional() }), request.body).drive;
      const scopes = drive
        ? [DRIVE_SCOPE]
        : requiredScopes().filter((scope) => !includesDocuments([scope]));
      if (scopes.length === 0) {
        throw new AppError(
          409,
          'google.no_scopes',
          'Aktiviere zuerst ein Plugin, das Google braucht (z. B. Gmail).',
        );
      }
      for (const [state, entry] of pending) {
        if (entry.expires < Date.now()) pending.delete(state);
      }
      const state = randomBytes(32).toString('base64url');
      const { verifier, challenge } = createPkce();
      pending.set(state, {
        connectionId: connection.id,
        stamp: revision(ctx, connection.id),
        sessionId: request.auth.sessionId,
        verifier,
        scopes,
        expires: Date.now() + STATE_TTL,
      });
      return { url: authorizationUrl({ clientId, redirectUri, scopes, state, challenge }) };
    },
  );

  // The browser comes back from Google. `warn`: the request log must not keep the code.
  app.get(CALLBACK_PATH, { config, logLevel: 'warn' }, async (request, reply) => {
    const query = parse(
      z.object({ state: z.string(), code: z.string().optional(), error: z.string().optional() }),
      request.query,
    );
    const back = (outcome: string) => reply.redirect(`/settings?google=${outcome}`);
    const entry = pending.get(query.state);
    pending.delete(query.state);
    const sameSession =
      request.auth?.kind === 'session' && request.auth.sessionId === entry?.sessionId;
    if (!entry || !sameSession || entry.expires < Date.now()) return back('expired');
    if (!query.code) return back('denied');
    try {
      if (entry.stamp !== revision(ctx, entry.connectionId)) return back('expired');
      const { scopes } = await ctx.connections.connectGoogle(
        entry.connectionId,
        { code: query.code, verifier: entry.verifier, redirectUri },
        actorOf(request),
      );
      return back(entry.scopes.every((scope) => scopes.includes(scope)) ? 'ok' : 'missing_scopes');
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      app.log.warn(`Google-Anmeldung fehlgeschlagen: ${error.code}`);
      return back('failed');
    }
  });

  // Public: the ticket is the credential (see plugins/tokens.ts).
  app.post(
    TOKEN_PATH,
    { config: { public: true, rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request) => {
      const { ticket } = parse(z.object({ ticket: z.string().max(200) }), request.body);
      const tokens = await pluginTokens(ctx).redeem(ticket);
      if (!tokens) throw new AppError(403, 'auth.forbidden', 'Keine Berechtigung.');
      return tokens;
    },
  );
};

export default google;
