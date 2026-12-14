/** Test helpers: an app on an in-memory database and a logged-in owner. */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { openDatabase } from '@werkbank/db';
import { buildApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import type { Lookup } from '../notify/safe-url.ts';
import { SESSION_COOKIE } from '../auth/session.ts';

export const OWNER = { email: 'owner@example.org', password: 'test-password-123' };

export async function createTestApp(
  env: Record<string, string> = {},
  logStream?: { write(line: string): void },
  fetcher?: typeof fetch,
  lookup?: Lookup,
): Promise<FastifyInstance> {
  const config = loadConfig({
    WERKBANK_LOG_LEVEL: logStream ? 'info' : 'silent',
    WERKBANK_OWNER_EMAIL: OWNER.email,
    WERKBANK_OWNER_PASSWORD: OWNER.password,
    WERKBANK_WEB_DIST: 'does-not-exist',
    // Keeps tests from writing a master.key into the data directory.
    WERKBANK_MASTER_KEY: randomBytes(32).toString('base64'),
    ...env,
  });
  const db = openDatabase(':memory:');
  const app = await buildApp({
    config,
    db,
    ...(logStream ? { logStream } : {}),
    ...(fetcher ? { fetcher } : {}),
    ...(lookup ? { lookup } : {}),
  });
  app.addHook('onClose', async () => db.$client.close());
  return app;
}

/** Logs the owner in and returns the cookies for `app.inject`. */
export async function loginOwner(app: FastifyInstance): Promise<Record<string, string>> {
  const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER });
  const session = response.cookies.find((c) => c.name === SESSION_COOKIE);
  if (!session) throw new Error(`Login failed: ${response.body}`);
  return { [SESSION_COOKIE]: session.value };
}
