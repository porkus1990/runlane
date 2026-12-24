/** State of the Google connect flow (database, one-time, bound to the session) against a fake Google. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { openDatabase } from '@runlane/db';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { PENDING_TTL_MS } from './auth/pending.ts';
import { OWNER, loginOwner, withBrowserOrigin } from './testing/app.ts';
import { HOST_SESSION_COOKIE, SESSION_COOKIE } from './auth/session.ts';
import { pluginTokens } from './plugins/tokens.ts';

const tmp = mkdtempSync(join(tmpdir(), 'runlane-google-state-'));
const masterKey = randomBytes(32).toString('base64');
const db = openDatabase(':memory:');
let grantedScope = '';
let refreshError: string | null = null;
let lastVerifier = '';
const fakeGoogle = (async (_url: string | URL | Request, init?: RequestInit) => {
  const body = new URLSearchParams(String(init!.body));
  if (body.get('grant_type') === 'refresh_token' && refreshError)
    return Response.json({ error: refreshError }, { status: 400 });
  lastVerifier = body.get('code_verifier') ?? lastVerifier;
  return Response.json({
    access_token: 'ya29.fake',
    expires_in: 3599,
    token_type: 'Bearer',
    ...(body.get('grant_type') === 'authorization_code'
      ? { refresh_token: 'refresh-value', scope: grantedScope }
      : {}),
  });
}) as typeof fetch;

const apps: FastifyInstance[] = [];
async function build() {
  const config = loadConfig({
    RUNLANE_LOG_LEVEL: 'silent',
    RUNLANE_OWNER_EMAIL: OWNER.email,
    RUNLANE_OWNER_PASSWORD: OWNER.password,
    RUNLANE_WEB_DIST: 'does-not-exist',
    RUNLANE_MASTER_KEY: masterKey,
    RUNLANE_DATA: join(tmp, 'data'),
  });
  const app = await buildApp({ config, db, fetcher: fakeGoogle });
  apps.push(app);
  withBrowserOrigin(app, config.publicUrl);
  return app;
}

let app: FastifyInstance;
let cookies: Record<string, string>;
let id: string;
let scopes: string[];
const call = (method: 'GET' | 'POST', url: string, as = cookies) =>
  app.inject({ method, url, cookies: as });
const authorize = async (as = cookies) =>
  new URL((await call('POST', `/api/connections/${id}/google/authorize`, as)).json().url);
const callback = (state: string, as = cookies) =>
  call('GET', `/api/google/callback?state=${state}&code=the-code`, as);

beforeAll(async () => {
  app = await build();
  cookies = await loginOwner(app);
  const created = await app.inject({
    method: 'POST',
    url: '/api/connections',
    cookies,
    payload: {
      type: 'google',
      name: 'Google',
      secret: 'client-secret',
      config: { client_id: 'c1' },
    },
  });
  id = created.json().connection.id;
  const origin = { source: 'builtin', location: 'gmail' };
  const { plugin } = (
    await app.inject({ method: 'POST', url: '/api/plugins/preview', cookies, payload: origin })
  ).json();
  await app.inject({ method: 'POST', url: '/api/plugins', cookies, payload: origin });
  await app.inject({
    method: 'POST',
    url: '/api/plugins/gmail/enable',
    cookies,
    payload: { digest: plugin.digest, permissions: plugin.permissions },
  });
  scopes = (await call('GET', '/api/google')).json().scopes;
  grantedScope = scopes.join(' ');
});
afterAll(async () => {
  vi.useRealTimers();
  for (const a of apps) await a.close().catch(() => undefined);
  db.$client.close();
  rmSync(tmp, { recursive: true, force: true });
});

test('a restart between start and return keeps the flow; the state works once', async () => {
  const state = (await authorize()).searchParams.get('state')!;
  const dump = JSON.stringify(db.$client.prepare('SELECT * FROM auth_pending').all());
  expect(dump).not.toContain(state);
  await app.close();
  app = await build();
  expect((await callback(state)).headers.location).toBe('/settings?google=ok');
  expect(dump).not.toContain(lastVerifier);
  expect(lastVerifier.length).toBeGreaterThan(20);
  expect((await callback(state)).headers.location).toBe('/settings?google=expired');
});

test('the flow is bound to the session that started it', async () => {
  const state = (await authorize()).searchParams.get('state')!;
  const other = await loginOwner(app);
  expect(Object.values(other)[0]).not.toBe(Object.values(cookies)[0]);
  expect((await callback(state, other)).headers.location).toBe('/settings?google=expired');
  // Spent by the failed attempt: the right session cannot use it afterwards either.
  expect((await callback(state)).headers.location).toBe('/settings?google=expired');
  void SESSION_COOKIE;
  void HOST_SESSION_COOKIE;
});

test('an expired flow is refused', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const state = (await authorize()).searchParams.get('state')!;
  vi.setSystemTime(Date.now() + PENDING_TTL_MS + 1000);
  expect((await callback(state)).headers.location).toBe('/settings?google=expired');
  vi.useRealTimers();
});

test('a consent that grants fewer scopes is reported; asking again upgrades it', async () => {
  grantedScope = scopes.slice(0, 1).join(' ');
  const first = (await authorize()).searchParams.get('state')!;
  expect((await callback(first)).headers.location).toBe('/settings?google=missing_scopes');
  grantedScope = scopes.join(' ');
  const second = await authorize();
  expect(second.searchParams.get('scope')).toBe(scopes.join(' '));
  expect((await callback(second.searchParams.get('state')!)).headers.location).toBe(
    '/settings?google=ok',
  );
  const list = (await call('GET', '/api/connections')).json();
  expect(list.connections[0]).toMatchObject({ status: 'ok', scopes });
});

test('a revoked grant gives a defined error on the next use, not a silent failure', async () => {
  // Connect here: this test must not rely on a grant left behind by another one.
  const state = (await authorize()).searchParams.get('state')!;
  expect((await callback(state)).headers.location).toBe('/settings?google=ok');
  const run = app.ctx.repos.runs.create({
    card_id: app.ctx.repos.cards.create({
      project_id: (await createProject()).id,
      column_id: app.ctx.repos.columns.listByProject((await createProject()).id)[0]!.id,
      number: 1,
      title: 't',
    } as never).id,
    attempt: 1,
    status: 'claimed',
    executor: 'fake',
    prompt: '',
  } as never);
  const ticket = pluginTokens(app.ctx).issue(run.id, id);
  refreshError = 'invalid_grant';
  const reply = await app.inject({
    method: 'POST',
    url: '/api/plugin-token',
    payload: { ticket },
  });
  expect(reply.statusCode).toBe(409);
  expect(reply.json().error.code).toBe('google.invalid_grant');
  const check = await call('POST', `/api/connections/${id}/check`);
  expect(check.json()).toMatchObject({ result: { code: 'invalid_token' } });
  refreshError = null;
});

async function createProject() {
  const existing = app.ctx.repos.projects.list()[0];
  if (existing) return existing;
  await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies,
    payload: { slug: 'demo', name: 'Demo' },
  });
  return app.ctx.repos.projects.list()[0]!;
}
