/** Test helpers: an app on an in-memory database and a logged-in owner. */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { openDatabase } from '@runlane/db';
import { buildApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import type { Lookup } from '../notify/safe-url.ts';
import { HOST_SESSION_COOKIE, SESSION_COOKIE } from '../auth/session.ts';

export const OWNER = { email: 'owner@example.org', password: 'test-password-123' };

export async function createTestApp(
  env: Record<string, string> = {},
  logStream?: { write(line: string): void },
  fetcher?: typeof fetch,
  lookup?: Lookup,
  onRoute?: (route: RouteOptions) => void,
): Promise<FastifyInstance> {
  const config = loadConfig({
    RUNLANE_LOG_LEVEL: logStream ? 'info' : 'silent',
    RUNLANE_OWNER_EMAIL: OWNER.email,
    RUNLANE_OWNER_PASSWORD: OWNER.password,
    RUNLANE_WEB_DIST: 'does-not-exist',
    // Keeps tests from writing a master.key into the data directory.
    RUNLANE_MASTER_KEY: randomBytes(32).toString('base64'),
    // Lets the issue tests run once with the sync engine (`RUNLANE_ISSUE_SYNC_ENGINE=0 pnpm exec vitest ...`: the old service).
    ...(process.env['RUNLANE_ISSUE_SYNC_ENGINE']
      ? { RUNLANE_ISSUE_SYNC_ENGINE: process.env['RUNLANE_ISSUE_SYNC_ENGINE'] }
      : {}),
    ...env,
  });
  const db = openDatabase(':memory:');
  const app = await buildApp({
    config,
    db,
    ...(logStream ? { logStream } : {}),
    ...(fetcher ? { fetcher } : {}),
    ...(lookup ? { lookup } : {}),
    ...(onRoute ? { onRoute } : {}),
  });
  app.addHook('onClose', async () => db.$client.close());
  withBrowserOrigin(app, config.publicUrl);
  return app;
}

/** Logs the owner in and returns the cookies for `app.inject`. */
export async function loginOwner(app: FastifyInstance): Promise<Record<string, string>> {
  const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER });
  const session = response.cookies.find(
    (c) => (c.name === SESSION_COOKIE || c.name === HOST_SESSION_COOKIE) && c.value !== '',
  );
  if (!session) throw new Error(`Login failed: ${response.body}`);
  return { [session.name]: session.value };
}

/**
 * Browsers always send `Origin` on writes. Test requests that carry a session cookie get the public
 * origin unless the test sets an `origin` header itself (an empty string means "send none").
 */
export function withBrowserOrigin(app: FastifyInstance, publicUrl: string): void {
  const inject = app.inject.bind(app) as (...args: unknown[]) => unknown;
  (app as unknown as { inject: unknown }).inject = (...args: unknown[]) => {
    const options = args[0];
    if (options && typeof options === 'object') {
      const o = options as { cookies?: object; headers?: Record<string, string>; method?: string };
      const write = ['POST', 'PUT', 'PATCH', 'DELETE'].includes((o.method ?? 'GET').toUpperCase());
      const hasCookie = o.cookies !== undefined || o.headers?.cookie !== undefined;
      const headers = o.headers ?? {};
      if (write && hasCookie && !Object.keys(headers).some((k) => k.toLowerCase() === 'origin')) {
        args[0] = { ...o, headers: { ...headers, origin: publicUrl } };
      } else if (headers.origin === '') {
        const { origin: _drop, ...rest } = headers;
        args[0] = { ...o, headers: rest };
      }
    }
    return inject(...args);
  };
}
