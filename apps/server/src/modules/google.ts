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
const config = { ownerOnly: true };

const google: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const redirectUri = `${ctx.config.publicUrl}${CALLBACK_PATH}`;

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
      ctx.authPending.purge();
      const state = randomBytes(32).toString('base64url');
      const { verifier, challenge } = createPkce();
      ctx.authPending.start({
        purpose: 'google',
        handle: state,
        ip: request.ip,
        verifier,
        sessionId: request.auth.sessionId,
        payload: { connectionId: connection.id, scopes, stamp: revision(ctx, connection.id) },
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
    // Atomic and one-time; expired flows are not returned.
    const entry = ctx.authPending.redeem('google', query.state);
    const sessionId = request.auth?.kind === 'session' ? request.auth.sessionId : undefined;
    if (!entry || sessionId === undefined || !entry.sessionMatches(sessionId)) {
      return back('expired');
    }
    const connectionId = String(entry.payload['connectionId'] ?? '');
    const wanted = Array.isArray(entry.payload['scopes'])
      ? (entry.payload['scopes'] as string[])
      : [];
    if (!query.code) return back('denied');
    try {
      if (entry.payload['stamp'] !== revision(ctx, connectionId)) return back('expired');
      const { scopes } = await ctx.connections.connectGoogle(
        connectionId,
        { code: query.code, verifier: entry.verifier, redirectUri },
        actorOf(request),
      );
      return back(wanted.every((scope) => scopes.includes(scope)) ? 'ok' : 'missing_scopes');
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      app.log.warn({ err: error, code: error.code }, 'Google-Anmeldung fehlgeschlagen');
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
