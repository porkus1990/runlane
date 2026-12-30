import { existsSync } from 'node:fs';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type RouteOptions } from 'fastify';
import { assertRecoveryComplete } from './backup/recovery.ts';
import { createRepositories, type DatabaseHandle } from '@runlane/db';
import { createRedactor } from '@runlane/shared';
import { SESSION_COOKIE } from './auth/session.ts';
import { LiveAccess } from './auth/live.ts';
import { guard, recheckAccess } from './auth/guard.ts';
import { createHttpMetrics } from './metrics/http.ts';
import { ensureOwner } from './auth/owner.ts';
import type { Config } from './config.ts';
import { createConnectionService } from './connections/service.ts';
import type { AppContext } from './context.ts';
import { errorBody, errorHandler } from './errors.ts';
import { EventHub } from './events.ts';
import { registerModules } from './modules/index.ts';
import { markDeprecated, rewriteVersionedUrl } from './api-version.ts';
import type { RouteEntry } from './openapi/build.ts';
import { genReqId } from './request-id.ts';
import { createLoginGuard } from './auth/login-guard.ts';
import { createAuthPending } from './auth/pending.ts';
import { warnMissingProxyConfig } from './auth/proxy-warning.ts';
import { createPinnedFetch } from '@runlane/providers';
import { systemLookup, type Lookup } from './notify/safe-url.ts';
import './types.ts';
import { openKeySource } from './vault/keys.ts';
import { createVault } from './vault/vault.ts';

/** Browser features the web app does not use (checked: no camera, microphone, location, payment). */
const PERMISSIONS_POLICY = [
  'camera',
  'microphone',
  'geolocation',
  'payment',
  'usb',
  'serial',
  'bluetooth',
  'midi',
  'display-capture',
  'accelerometer',
  'gyroscope',
  'magnetometer',
]
  .map((feature) => `${feature}=()`)
  .join(', ');

export interface AppOptions {
  config: Config;
  db: DatabaseHandle;
  /** Where log lines go; default stdout. Used by tests. */
  logStream?: { write(line: string): void };
  /** HTTP client for calls to foreign services; tests pass a fake. */
  fetcher?: typeof fetch;
  /** DNS lookup for checking outgoing addresses; tests pass a fake. */
  lookup?: Lookup;
  /** Called for every registered route; tests use it to enumerate the routes (see route-matrix.test.ts). */
  onRoute?: (route: RouteOptions) => void;
}

export async function buildApp({
  config,
  db,
  logStream,
  fetcher: injectedFetcher,
  lookup = systemLookup,
  onRoute,
}: AppOptions): Promise<FastifyInstance> {
  // Production: every outgoing call is bound to the address that was checked (HS-7). Git servers
  // and ntfy may be internal (D-200); push services must be public.
  const fetcher = injectedFetcher ?? createPinnedFetch({ allowInternal: true, resolve: lookup });
  const pushFetcher =
    injectedFetcher ?? createPinnedFetch({ allowInternal: false, resolve: lookup });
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
    // The id is chosen by `genReqId` (validated), never taken blindly from the header.
    requestIdHeader: false,
    // `/api/v1/...` is routed as `/api/...` (api-version.ts); the guard sees one route table.
    rewriteUrl: (req) => rewriteVersionedUrl(req.url ?? ''),
    genReqId,
    // Idle keep-alive connections are closed on shutdown; streams get a closing event first and
    // anything still open after the shutdown limit is cut by `lifecycle.ts`.
    forceCloseConnections: 'idle',
    // Rate limits count per client, not per proxy.
    trustProxy: config.trustProxy,
  });

  const routeTable: RouteEntry[] = [];
  app.decorate('routeTable', routeTable);
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat())
      routeTable.push({
        method,
        url: route.url,
        config: (route.config ?? {}) as RouteEntry['config'],
      });
  });
  if (onRoute) app.addHook('onRoute', onRoute);

  const repos = createRepositories(db);
  assertRecoveryComplete(repos);
  const keys = openKeySource({
    envKey: config.masterKey,
    dataDir: config.dataDir,
    hasSecrets: repos.secrets.list().length > 0,
    warn: (message) => app.log.warn(message),
  });
  if (keys.kind === 'file' && !config.requireExternalKey) {
    app.log.warn(
      'Der Tresor-Schlüssel liegt neben der Datenbank (master.key). Für Betrieb mit höherem Schutzbedarf RUNLANE_MASTER_KEY oder RUNLANE_MASTER_KEY_FILE setzen und RUNLANE_REQUIRE_EXTERNAL_KEY=1 verwenden.',
    );
  }
  for (const { key } of keys.keys()) redactor.addSecret(key.toString('base64'));
  const vault = createVault(repos, keys, redactor);

  const ctx: AppContext = {
    config,
    db,
    repos,
    live: new LiveAccess(),
    loginGuard: createLoginGuard(repos, keys.keys()[0]!.key),
    authPending: createAuthPending(repos, keys.keys()[0]!.key),
    events: new EventHub(),
    redactor,
    fetcher,
    pushFetcher,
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
  warnMissingProxyConfig(app, config.trustProxy);
  await app.register(websocket);

  const httpMetrics = createHttpMetrics();
  app.decorate('httpMetrics', httpMetrics);
  app.addHook('onResponse', async (request, reply) => {
    // The route pattern (never the concrete path) keeps the label set small and free of ids.
    httpMetrics.observe(
      request.method,
      request.routeOptions?.url,
      reply.statusCode,
      reply.elapsedTime / 1000,
    );
  });
  app.addHook('onClose', async () => httpMetrics.close());
  // `forceCloseConnections: 'idle'` looks only once. A connection whose last answer goes out after that
  // would keep the server open until the client hangs up. Node also does not count a connection as idle
  // that never sent a byte (browsers and fetch open spare ones), so those are closed here.
  const sockets = new Set<Socket>();
  app.server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  app.addHook('preClose', async () => {
    const timer = setInterval(() => {
      app.server.closeIdleConnections();
      for (const socket of sockets) if (socket.bytesRead === 0) socket.destroy();
    }, 100);
    app.server.once('close', () => clearInterval(timer));
    timer.unref();
  });
  app.addHook('onRequest', async (request) => guard(ctx, request));
  app.addHook('preHandler', async (request) => recheckAccess(ctx, request));
  // Only over https: browsers ignore it on http, and the header must not promise TLS that is absent.
  const hsts = config.publicUrl.startsWith('https:');
  app.addHook('onSend', async (request, reply) => {
    reply.header('X-Request-Id', request.id);
    markDeprecated(request, reply);
    // `style-src 'unsafe-inline'` stays on purpose (DECISIONS E-14): @xterm/xterm creates <style>
    // elements at runtime, which a nonce cannot cover without patching the library. Scripts stay
    // strict ('self' only), so style injection cannot turn into script execution.
    if (!reply.hasHeader('Content-Security-Policy'))
      reply.header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; frame-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
      );
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    // No feature of the web app needs these; the plugin frame is sandboxed and gets none either.
    reply.header('Permissions-Policy', PERMISSIONS_POLICY);
    if (hsts) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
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
    return reply
      .status(404)
      .send(errorBody('common.not_found', 'Nicht gefunden.', undefined, request.id));
  });

  await ensureOwner(ctx, app.log);
  return app;
}
