import { existsSync } from 'node:fs';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { createRepositories, type DatabaseHandle } from '@werkbank/db';
import { createRedactor } from '@werkbank/shared';
import { SESSION_COOKIE } from './auth/session.ts';
import { LiveAccess } from './auth/live.ts';
import { guard, recheckAccess } from './auth/guard.ts';
import { ensureOwner } from './auth/owner.ts';
import type { Config } from './config.ts';
import { createConnectionService } from './connections/service.ts';
import type { AppContext } from './context.ts';
import { errorBody, errorHandler } from './errors.ts';
import { EventHub } from './events.ts';
import { registerModules } from './modules/index.ts';
import { systemLookup, type Lookup } from './notify/safe-url.ts';
import './types.ts';
import { openKeySource } from './vault/keys.ts';
import { createVault } from './vault/vault.ts';

export interface AppOptions {
  config: Config;
  db: DatabaseHandle;
  /** Where log lines go; default stdout. Used by tests. */
  logStream?: { write(line: string): void };
  /** HTTP client for calls to foreign services; tests pass a fake. */
  fetcher?: typeof fetch;
  /** DNS lookup for checking outgoing addresses; tests pass a fake. */
  lookup?: Lookup;
}

export async function buildApp({
  config,
  db,
  logStream,
  fetcher = fetch,
  lookup = systemLookup,
}: AppOptions): Promise<FastifyInstance> {
  const redactor = createRedactor();
  if (config.oidc) redactor.addSecret(config.oidc.secret);
  if (config.metricsToken) redactor.addSecret(config.metricsToken);
  if (config.masterKey) redactor.addSecret(config.masterKey);

  const app = Fastify({
    logger: {
      level: config.logLevel,
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          url: req.url.split('?')[0],
        }),
      },
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        ...['password', 'secret', 'token', 'secrets'].flatMap((key) => [key, `*.${key}`]),
      ],
      // Last line of defence: every serialised log line passes the redactor.
      hooks: { streamWrite: redactor.redact },
      ...(logStream ? { stream: logStream } : {}),
    },
    forceCloseConnections: true,
    // Rate limits count per client, not per proxy.
    trustProxy: config.trustProxy,
  });

  const repos = createRepositories(db);
  const keys = openKeySource({
    envKey: config.masterKey,
    dataDir: config.dataDir,
    hasSecrets: repos.secrets.list().length > 0,
    warn: (message) => app.log.warn(message),
  });
  for (const { key } of keys.keys()) redactor.addSecret(key.toString('base64'));
  const vault = createVault(repos, keys, redactor);

  const ctx: AppContext = {
    config,
    db,
    repos,
    live: new LiveAccess(),
    events: new EventHub(),
    redactor,
    fetcher,
    lookup,
    connections: createConnectionService({
      db,
      repos,
      vault,
      redactor,
      fetcher,
      graphEnabled: config.graphEnabled === true,
    }),
    setupToken: null,
  };
  app.decorate('ctx', ctx);
  app.decorateRequest('auth', null);
  app.setErrorHandler(errorHandler);

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket);

  app.addHook('onRequest', async (request) => guard(ctx, request));
  app.addHook('preHandler', async (request) => recheckAccess(ctx, request));
  app.addHook('onSend', async (_request, reply) => {
    if (!reply.hasHeader('Content-Security-Policy'))
      reply.header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; frame-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
      );
    reply.header('X-Content-Type-Options', 'nosniff');
    if (!reply.hasHeader('X-Frame-Options')) reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
  });

  await registerModules(app);

  const hasWeb = existsSync(join(config.webDist, 'index.html'));
  if (hasWeb)
    await app.register(fastifyStatic, {
      root: config.webDist,
      preCompressed: true,
      setHeaders(reply, file) {
        // Start same-origin reads while the browser loads the first scripts.
        // Each request is still authenticated by guard. Never introduce API
        // traffic in practice, setup or login documents.
        const request = reply.request;
        if (
          file.endsWith('index.html') &&
          request.method === 'GET' &&
          /^\/(?:inbox)?(?:\?|$)/.test(request.url) &&
          request.cookies[SESSION_COOKIE]
        ) {
          reply.header('Cache-Control', 'private, no-cache');
          reply.header(
            'Link',
            ['/api/auth/me', '/api/projects', '/api/workspace?view=overview']
              .map((path) => '<' + path + '>; rel=preload; as=fetch; crossorigin')
              .join(', '),
          );
        }
        // Only Vite's hashed output is safe to reuse without revalidation across deployments.
        if (/[\\/]assets[\\/][^\\/]+-[\w-]{8}\.(?:js|css)(?:\.(?:br|gz))?$/.test(file))
          reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      },
    });

  app.setNotFoundHandler((request, reply) => {
    // Client-side routes of the web app get the index page.
    const isPage = request.method === 'GET' && !/^\/(api|health)(\/|\?|$)/.test(request.url);
    if (hasWeb && isPage && request.headers.accept?.includes('text/html')) {
      return reply.sendFile('index.html');
    }
    return reply.status(404).send(errorBody('common.not_found', 'Nicht gefunden.'));
  });

  await ensureOwner(ctx, app.log);
  return app;
}
