import type { FastifyPluginAsync } from 'fastify';
import { GRAPH_CAPABILITIES, GRAPH_SCOPES, idSchema } from '@werkbank/shared';
import { z } from 'zod';
import { actorOf, currentAuth } from '../auth/guard.ts';
import { graphCreateSchema } from '../connections/graph-service.ts';
import type { GraphAuthorization } from '../connections/graph.ts';
import { AppError, notFound, parse } from '../errors.ts';

export const GRAPH_CALLBACK_PATH = '/api/graph/callback';
const querySchema = z.object({
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code: z.string().min(1).max(8192).optional(),
});
const ttl = 10 * 60_000;
const config = { ownerOnly: true, sessionOnly: true };
const write = { ...config, rateLimit: { max: 20, timeWindow: '1 minute' } };
type ById = { Params: { id: string } };

const graph: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const redirectUri = ctx.config.publicUrl + GRAPH_CALLBACK_PATH;
  const enabled = ctx.config.graphEnabled === true;
  const pending = new Map<
    string,
    {
      id: string;
      sessionId: string;
      expires: number;
      grant: GraphAuthorization;
    }
  >();

  function available() {
    if (!enabled) throw new AppError(403, 'graph.disabled', 'Microsoft Graph ist deaktiviert.');
  }

  app.get('/api/graph/connections', { config }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      enabled,
      redirect_uri: redirectUri,
      capabilities: GRAPH_SCOPES,
      connections: ctx.connections.listGraph(actorOf(request)),
    };
  });

  app.post('/api/graph/connections', { config: write }, async (request, reply) => {
    available();
    const input = parse(graphCreateSchema, request.body);
    const connection = ctx.connections.createGraph(input, actorOf(request));
    return reply.status(201).send({ connection });
  });

  app.post<ById>(
    '/api/graph/connections/:id/authorize',
    { config: write },
    async (request, reply) => {
      available();
      if (request.auth?.kind !== 'session') throw notFound();
      const id = parse(idSchema, request.params.id);
      const body = parse(z.strictObject({ capability: z.enum(GRAPH_CAPABILITIES) }), request.body);
      const now = Date.now();
      for (const [state, request] of pending) if (request.expires <= now) pending.delete(state);
      if (pending.size >= 1000)
        throw new AppError(
          429,
          'graph.rate_limited',
          'Zu viele Anfragen. Bitte später erneut versuchen.',
        );
      const { url, grant } = ctx.connections.startGraph(
        id,
        body.capability,
        redirectUri,
        actorOf(request),
      );
      pending.set(grant.state, {
        id,
        sessionId: request.auth.sessionId,
        expires: now + ttl,
        grant,
      });
      return reply.header('Cache-Control', 'no-store').send({ url });
    },
  );

  app.post<ById>('/api/graph/connections/:id/revoke', { config: write }, async (request) => {
    parse(z.strictObject({}), request.body);
    const id = parse(idSchema, request.params.id);
    return { connection: ctx.connections.revokeGraph(id, actorOf(request)) };
  });

  app.get(GRAPH_CALLBACK_PATH, { config: write, logLevel: 'warn' }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    const back = (outcome: string) =>
      reply.redirect(`/settings?graph=${outcome}#settings-microsoft-graph`);
    const query = querySchema.safeParse(request.query);
    if (!enabled || !query.success || request.auth?.kind !== 'session') return back('expired');
    const auth = request.auth;
    const entry = pending.get(query.data.state);
    if (!entry || entry.sessionId !== auth.sessionId) return back('expired');
    pending.delete(query.data.state);
    if (entry.expires <= Date.now()) return back('expired');
    if (!query.data.code) return back('denied');
    try {
      await ctx.connections.connectGraph(
        entry.id,
        entry.grant,
        query.data.code,
        actorOf(request),
        () => {
          const live = currentAuth(ctx, auth);
          if (live?.kind !== 'session' || live.user.role !== 'owner')
            throw new AppError(401, 'graph.expired', 'Bitte erneut in Runlane anmelden.');
        },
      );
      return back('ok');
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      if (error.code === 'graph.scope') return back('scope');
      if (error.code === 'graph.identity') return back('identity');
      if (error.code === 'graph.changed') return back('expired');
      if (error.statusCode === 429) return back('rate_limited');
      return back('failed');
    }
  });
};

export default graph;
