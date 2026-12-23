import { generateKeyPairSync, sign, createHash, randomBytes } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openDatabase } from '@runlane/db';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { readDiagnostics } from './diagnostics/report.ts';
import { PENDING_PER_IP, PENDING_TTL_MS } from './auth/pending.ts';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';
import { SESSION_COOKIE } from './auth/session.ts';

const issuer = 'https://identity.example.org';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Synthetic identity provider: signs ID tokens with whatever the test sets in `claims`. */
function createProvider() {
  const state = {
    nonce: '',
    challenge: '',
    calls: 0,
    verifier: '',
    claims: { sub: 'owner-1', acr: 'strong' } as Record<string, unknown>,
    authTime: ((now: number) => now - 30) as ((now: number) => number) | undefined,
  };
  const fetcher: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/.well-known/openid-configuration')
      return Response.json({
        issuer,
        authorization_endpoint: issuer + '/authorize',
        token_endpoint: issuer + '/token',
        jwks_uri: issuer + '/keys',
        id_token_signing_alg_values_supported: ['RS256'],
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
      });
    if (path === '/keys')
      return Response.json({
        keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }],
      });
    if (path !== '/token') throw new Error('Unexpected request');
    state.calls++;
    const params = new URLSearchParams(String(init?.body));
    state.verifier = params.get('code_verifier')!;
    if (createHash('sha256').update(state.verifier).digest('base64url') !== state.challenge)
      return new Response(null, { status: 400 });
    const iat = Math.floor(Date.now() / 1000);
    const payload =
      encode({ alg: 'RS256', kid: 'k' }) +
      '.' +
      encode({
        aud: 'runlane',
        iss: issuer,
        iat,
        exp: iat + 300,
        nonce: state.nonce,
        ...(state.authTime ? { auth_time: state.authTime(iat) } : {}),
        ...state.claims,
      });
    const signature = sign('RSA-SHA256', Buffer.from(payload), privateKey).toString('base64url');
    return Response.json({
      token_type: 'Bearer',
      access_token: 'not-used',
      id_token: payload + '.' + signature,
    });
  };
  return { state, fetcher };
}

const baseEnv = {
  RUNLANE_PUBLIC_URL: 'https://run.example.org',
  RUNLANE_OIDC_ISSUER: issuer,
  RUNLANE_OIDC_CLIENT_ID: 'runlane',
  RUNLANE_OIDC_CLIENT_SECRET: 'fixture',
  RUNLANE_OIDC_OWNER_SUB: 'owner-1',
};

const apps: FastifyInstance[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const app of apps.splice(0)) await app.close();
});
async function open(env: Record<string, string>, provider = createProvider()) {
  const app = await createTestApp({ ...baseEnv, ...env }, undefined, provider.fetcher);
  apps.push(app);
  return { app, ...provider };
}

/** Starts a flow and returns the request for the callback. */
async function start(
  app: FastifyInstance,
  provider: ReturnType<typeof createProvider>,
  remoteAddress?: string,
) {
  const reply = await app.inject({
    url: '/api/auth/oidc/start',
    ...(remoteAddress ? { remoteAddress } : {}),
  });
  expect(reply.statusCode, reply.body).toBe(302);
  const params = new URL(String(reply.headers.location)).searchParams;
  provider.state.nonce = params.get('nonce')!;
  provider.state.challenge = params.get('code_challenge')!;
  const cookie = reply.cookies[0]!;
  return {
    params,
    url: '/api/auth/oidc/callback?code=example&state=' + params.get('state'),
    cookies: { [cookie.name]: cookie.value },
  };
}

test('OIDC verifies signed ID tokens, PKCE, MFA, state, subject and one-time browser binding', async () => {
  const { app, state, ...rest } = await open({ RUNLANE_OIDC_MFA_ACR: 'strong' });
  const provider = { state, ...rest };
  const auth = await start(app, provider);
  expect(auth.params.get('code_challenge_method')).toBe('S256');
  const reply = await app.inject(auth);
  expect(reply.statusCode, reply.body).toBe(302);
  expect(reply.cookies.some((c) => c.name === SESSION_COOKIE && c.secure)).toBe(true);
  expect((await app.inject(auth)).statusCode).toBe(401);
  const wrong = await start(app, provider);
  expect((await app.inject({ ...wrong, url: wrong.url + 'bad' })).statusCode).toBe(401);
  expect(state.calls).toBe(1);
  state.claims.acr = 'weak';
  expect((await app.inject(await start(app, provider))).statusCode).toBe(401);
  state.claims.acr = 'strong';
  state.claims.sub = 'not-bound';
  expect((await app.inject(await start(app, provider))).statusCode).toBe(401);
});

test('a restart between start and return does not break the flow; the state is single use', async () => {
  const provider = createProvider();
  const db = openDatabase(':memory:');
  const masterKey = randomBytes(32).toString('base64');
  const build = async () => {
    const config = loadConfig({
      RUNLANE_LOG_LEVEL: 'silent',
      RUNLANE_OWNER_EMAIL: 'owner@example.org',
      RUNLANE_OWNER_PASSWORD: 'test-password-123',
      RUNLANE_WEB_DIST: 'does-not-exist',
      RUNLANE_MASTER_KEY: masterKey,
      ...baseEnv,
    });
    const app = await buildApp({ config, db, fetcher: provider.fetcher });
    apps.push(app);
    return app;
  };
  const first = await build();
  const auth = await start(first, provider);
  expect(db.$client.prepare('SELECT count(*) AS n FROM auth_pending').get()).toEqual({ n: 1 });
  await first.close();
  // New process on the same database: nothing is kept in memory.
  const second = await build();
  expect((await second.inject(auth)).statusCode).toBe(302);
  expect((await second.inject(auth)).statusCode).toBe(401);
  expect(provider.state.calls).toBe(1);
  expect(db.$client.prepare('SELECT count(*) AS n FROM auth_pending').get()).toEqual({ n: 0 });
  db.$client.close();
});

test('an expired flow is refused and purged', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const { app, ...provider } = await open({});
  const auth = await start(app, { ...provider });
  vi.setSystemTime(Date.now() + PENDING_TTL_MS + 1000);
  expect((await app.inject(auth)).statusCode).toBe(401);
  expect(provider.state.calls).toBe(0);
  const stale = await start(app, { ...provider });
  vi.setSystemTime(Date.now() + PENDING_TTL_MS + 1000);
  await app.inject('/api/auth/oidc/start');
  const rows = app.ctx.db.$client.prepare('SELECT count(*) AS n FROM auth_pending').get();
  expect(rows).toEqual({ n: 1 });
  expect((await app.inject(stale)).statusCode).toBe(401);
});

test('the limit per address displaces only that address', async () => {
  const { app, ...provider } = await open({});
  const p = { ...provider };
  const perAddress = () =>
    (
      app.ctx.db.$client
        .prepare('SELECT count(*) AS n FROM auth_pending GROUP BY ip_hash ORDER BY n')
        .all() as { n: number }[]
    ).map((r) => r.n);
  const first = await start(app, p, '10.0.0.1');
  const other = await start(app, p, '10.0.0.2');
  // The HTTP rate limit would stop a flood earlier, so fill from the service directly.
  for (let i = 0; i < PENDING_PER_IP + 5; i++) {
    app.ctx.authPending.start({
      purpose: 'oidc',
      handle: 'flood-' + i,
      ip: '10.0.0.1',
      verifier: 'v',
    });
  }
  expect(perAddress()).toEqual([1, PENDING_PER_IP]);
  // The oldest entry of the flooding address is gone, the other address is unaffected.
  expect(app.ctx.authPending.redeem('oidc', first.cookies['__Host-runlane_oidc']!)).toBeNull();
  expect((await app.inject(other)).statusCode).toBe(302);
});

test('max_age: auth_time must be recent; a missing or future auth_time is refused', async () => {
  const { app, ...provider } = await open({ RUNLANE_OIDC_MAX_AGE: '300' });
  const p = { ...provider };
  const auth = await start(app, p);
  expect(auth.params.get('max_age')).toBe('300');
  p.state.authTime = (now) => now - 10;
  expect((await app.inject(auth)).statusCode).toBe(302);
  p.state.authTime = (now) => now - 3600;
  expect((await app.inject(await start(app, p))).statusCode).toBe(401);
  p.state.authTime = (now) => now + 3600;
  expect((await app.inject(await start(app, p))).statusCode).toBe(401);
  p.state.authTime = undefined;
  expect((await app.inject(await start(app, p))).statusCode).toBe(401);
});

test('without max_age an old auth_time is not an error', async () => {
  const { app, ...provider } = await open({});
  const p = { ...provider };
  p.state.authTime = (now) => now - 86_400;
  const auth = await start(app, p);
  expect(auth.params.has('max_age')).toBe(false);
  expect((await app.inject(auth)).statusCode).toBe(302);
});

test('acr is checked against a set; the single-value variable stays an alias', async () => {
  const { app, ...provider } = await open({ RUNLANE_OIDC_ACR_VALUES: 'mfa, hardware' });
  const p = { ...provider };
  const auth = await start(app, p);
  expect(auth.params.get('acr_values')).toBe('mfa hardware');
  for (const [acr, status] of [
    ['mfa', 302],
    ['hardware', 302],
    ['password', 401],
  ] as const) {
    p.state.claims.acr = acr;
    expect((await app.inject(await start(app, p))).statusCode, acr).toBe(status);
  }
  delete p.state.claims.acr;
  expect((await app.inject(await start(app, p))).statusCode).toBe(401);

  const legacy = await open({ WERKBANK_OIDC_MFA_ACR: 'strong' });
  expect(legacy.app.ctx.config.oidc?.acr).toEqual(['strong']);
  const both = await open({ RUNLANE_OIDC_MFA_ACR: 'strong', RUNLANE_OIDC_ACR_VALUES: 'mfa' });
  expect(both.app.ctx.config.oidc?.acr).toEqual(['strong', 'mfa']);
});

test('the owner subject is flagged until a sign-in confirms it', async () => {
  const { app, ...provider } = await open({ RUNLANE_OIDC_OWNER_SUB: 'typo-sub' });
  const p = { ...provider };
  p.state.claims.sub = 'owner-1';
  expect((await readDiagnostics(app.ctx)).notices).toContain('oidc_owner_unbound');
  // The wrong subject cannot sign in, so it stays flagged.
  expect((await app.inject(await start(app, p))).statusCode).toBe(401);
  expect((await readDiagnostics(app.ctx)).notices).toContain('oidc_owner_unbound');

  const good = await open({});
  expect((await readDiagnostics(good.app.ctx)).notices).toContain('oidc_owner_unbound');
  expect((await good.app.inject(await start(good.app, good))).statusCode).toBe(302);
  expect((await readDiagnostics(good.app.ctx)).notices).not.toContain('oidc_owner_unbound');
  const none = await createTestApp({});
  apps.push(none);
  expect((await readDiagnostics(none.ctx)).notices).not.toContain('oidc_owner_unbound');
  void loginOwner;
});

test('the PKCE verifier is not stored in clear text', async () => {
  const { app, ...provider } = await open({});
  const p = { ...provider };
  const auth = await start(app, p);
  const dump = () => JSON.stringify(app.ctx.db.$client.prepare('SELECT * FROM auth_pending').all());
  const before = dump();
  expect(before).not.toContain(auth.cookies['__Host-runlane_oidc']!);
  expect((await app.inject(auth)).statusCode).toBe(302);
  expect(p.state.verifier.length).toBeGreaterThan(20);
  expect(before).not.toContain(p.state.verifier);
  expect(before).toContain('verifier_sealed');
});

test('the overall limit drops the oldest rows first', async () => {
  const app = await createTestApp({});
  apps.push(app);
  const row = (n: number) => ({
    purpose: 'oidc' as const,
    key_hash: 'k' + n,
    ip_hash: 'ip' + n,
    state: 's',
    nonce: 'n',
    verifier_sealed: 'x',
    session_hash: null,
    payload: '{}',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  const now = new Date().toISOString();
  for (let n = 0; n < 5; n++)
    app.ctx.repos.authPending.insert(row(n), now, { perIp: 20, total: 3 });
  const left = app.ctx.db.$client
    .prepare('SELECT key_hash FROM auth_pending ORDER BY key_hash')
    .all() as { key_hash: string }[];
  expect(left.map((r) => r.key_hash)).toEqual(['k2', 'k3', 'k4']);
});

test('requiring MFA invalidates legacy password sessions across an app restart', async () => {
  const db = openDatabase(':memory:');
  const env = {
    RUNLANE_OWNER_EMAIL: OWNER.email,
    RUNLANE_OWNER_PASSWORD: OWNER.password,
    RUNLANE_LOG_LEVEL: 'silent',
    RUNLANE_MASTER_KEY: randomBytes(32).toString('base64'),
    RUNLANE_BACKUP: '0',
    RUNLANE_PUBLIC_URL: 'https://run.example.org',
    RUNLANE_OIDC_ISSUER: 'https://identity.example.org',
    RUNLANE_OIDC_CLIENT_ID: 'runlane',
    RUNLANE_OIDC_CLIENT_SECRET: 'fixture',
    RUNLANE_OIDC_OWNER_SUB: 'owner-1',
  };
  try {
    const initial = await buildApp({ db, config: loadConfig(env) });
    const cookies = await loginOwner(initial);
    await initial.close();
    expect(() => loadConfig({ ...env, RUNLANE_OIDC_REQUIRED: '1' })).toThrow(
      /RUNLANE_OIDC_MFA_ACR/,
    );
    const config = loadConfig({
      ...env,
      RUNLANE_OIDC_REQUIRED: '1',
      RUNLANE_OIDC_MFA_ACR: 'strong',
    });
    const secured = await buildApp({ db, config });
    try {
      expect((await secured.inject({ url: '/api/auth/me', cookies })).statusCode).toBe(401);
      expect(secured.ctx.repos.sessions.list()).toHaveLength(0);
    } finally {
      await secured.close();
    }
  } finally {
    db.$client.close();
  }
});

test('an MFA policy implies a maximum sign-in age that also ends the session', async () => {
  const { app, ...provider } = await open({ RUNLANE_OIDC_MFA_ACR: 'strong' });
  const p = { ...provider };
  const auth = await start(app, p);
  expect(auth.params.get('acr_values')).toBe('strong');
  expect(auth.params.get('max_age')).toBe('900');
  const reply = await app.inject(auth);
  expect(reply.statusCode, reply.body).toBe(302);
  const cookie = reply.cookies.find((c) => c.name === '__Host-runlane_session')!;
  expect(cookie.secure).toBe(true);
  expect(cookie.maxAge).toBeLessThanOrEqual(870);
  expect(
    (await app.inject({ url: '/api/auth/me', cookies: { [cookie.name]: cookie.value } }))
      .statusCode,
  ).toBe(200);
  const refused = async () => (await app.inject(await start(app, p))).statusCode;
  delete p.state.claims.acr;
  expect(await refused()).toBe(401);
  p.state.claims.acr = 'strong';
  for (const age of [undefined, 901, -60]) {
    p.state.authTime = age === undefined ? undefined : (now) => now - age;
    expect(await refused(), String(age)).toBe(401);
  }
  p.state.authTime = (now) => now - 30;
  p.state.claims.iss = 'https://other.example.org';
  expect(await refused()).toBe(401);
});

test('the stricter of both age settings wins', async () => {
  const shorter = await open({ RUNLANE_OIDC_MFA_ACR: 'strong', RUNLANE_OIDC_MAX_AGE: '300' });
  expect(shorter.app.ctx.config.oidc?.maxAgeSeconds).toBe(300);
  const mfa = await open({
    RUNLANE_OIDC_MFA_ACR: 'strong',
    RUNLANE_OIDC_MFA_MAX_AGE_SECONDS: '120',
    RUNLANE_OIDC_MAX_AGE: '300',
  });
  expect(mfa.app.ctx.config.oidc?.maxAgeSeconds).toBe(120);
});
