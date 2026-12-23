/** API token policy (HS-4, DECISIONS E-04). */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createTestApp, loginOwner } from './testing/app.ts';
import { readDiagnostics } from './diagnostics/report.ts';

const DAY_MS = 24 * 60 * 60_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

let app: FastifyInstance;
let cookies: Record<string, string>;
let project: string;

const create = (payload: object, as: 'session' | { secret: string } = 'session') =>
  app.inject({
    method: 'POST',
    url: '/api/api-tokens',
    ...(as === 'session' ? { cookies } : { headers: { authorization: `Bearer ${as.secret}` } }),
    payload,
  });

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  project = (
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { slug: 'demo', name: 'P' },
    })
  ).json().project.id;
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

describe('expiry', () => {
  test('a missing expiry becomes the default of 90 days', async () => {
    const response = await create({ name: 't', scopes: ['api:read'] });
    expect(response.statusCode).toBe(201);
    const left = Date.parse(response.json().token.expires_at) - Date.now();
    expect(Math.round(left / DAY_MS)).toBe(90);
  });

  test('an expiry above the maximum is rejected, one below is kept', async () => {
    const tooLong = await create({ name: 't', scopes: ['api:read'], expires_at: inDays(366) });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().error.code).toBe('runners.token_expiry_too_long');
    const ok = await create({ name: 't', scopes: ['api:read'], expires_at: inDays(200) });
    expect(ok.statusCode).toBe(201);
    const past = await create({ name: 't', scopes: ['api:read'], expires_at: inDays(-1) });
    expect(past.json().error.code).toBe('runners.token_expiry_past');
  });

  test('RUNLANE_TOKEN_MAX_DAYS lowers the maximum and the default', async () => {
    const short = await createTestApp({ RUNLANE_TOKEN_MAX_DAYS: '10' });
    const owner = await loginOwner(short);
    const response = await short.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies: owner,
      payload: { name: 't', scopes: ['api:read'] },
    });
    expect(Math.round((Date.parse(response.json().token.expires_at) - Date.now()) / DAY_MS)).toBe(
      10,
    );
    const over = await short.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies: owner,
      payload: { name: 't', scopes: ['api:read'], expires_at: inDays(11) },
    });
    expect(over.statusCode).toBe(400);
    await short.close();
  });

  test('an expired token is rejected with 401', async () => {
    const { secret } = (await create({ name: 't', scopes: ['api:read'] })).json();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 91 * DAY_MS });
    const response = await app.inject({
      url: '/api/projects',
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('binding and scopes', () => {
  const cases = [
    { bound: false, scope: 'api:read', confirm: false, expiry: 90, status: 201 },
    { bound: false, scope: 'api:read', confirm: false, expiry: 366, status: 400 },
    { bound: false, scope: 'api:write', confirm: false, expiry: 7, status: 400 },
    { bound: false, scope: 'api:write', confirm: true, expiry: 7, status: 201 },
    { bound: false, scope: 'api:write', confirm: true, expiry: 31, status: 400 },
    { bound: false, scope: 'api:write', confirm: true, expiry: null, status: 201 },
    { bound: false, scope: 'mcp', confirm: false, expiry: 7, status: 400 },
    { bound: false, scope: 'runner', confirm: false, expiry: null, status: 201 },
    { bound: true, scope: 'api:read', confirm: false, expiry: null, status: 201 },
    { bound: true, scope: 'api:write', confirm: false, expiry: 90, status: 201 },
    { bound: true, scope: 'api:write', confirm: false, expiry: 366, status: 400 },
    { bound: true, scope: 'api:write', confirm: false, expiry: null, status: 201 },
  ] as const;
  test('an unbound runner token needs its own confirmation', async () => {
    const response = await create({ name: 't', scopes: ['runner'], project_id: null });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('runners.global_confirmation');
  });

  test.each(cases)('%j', async ({ bound, scope, confirm, expiry, status }) => {
    const response = await create({
      name: 't',
      scopes: [scope],
      allow_global: !bound && scope === 'runner',
      project_id: bound ? project : null,
      confirm_global_write: confirm,
      ...(expiry === null ? {} : { expires_at: inDays(expiry) }),
    });
    expect(response.statusCode).toBe(status);
    if (response.statusCode === 201) {
      const token = response.json().token;
      expect(token.expires_at).not.toBeNull();
      // The confirmation is not stored.
      expect(token).not.toHaveProperty('confirm_global_write');
    }
  });

  test('a global write token without an expiry gets at most 30 days', async () => {
    const response = await create({
      name: 't',
      scopes: ['api:write'],
      confirm_global_write: true,
    });
    expect(Math.round((Date.parse(response.json().token.expires_at) - Date.now()) / DAY_MS)).toBe(
      30,
    );
  });

  test('the confirmation does not work with a token, only with the owner session', async () => {
    const { secret } = (
      await create({ name: 'admin', scopes: ['api:write'], project_id: project })
    ).json();
    const response = await create(
      { name: 'x', scopes: ['api:write'], confirm_global_write: true, expires_at: inDays(5) },
      { secret },
    );
    expect(response.statusCode).toBe(403);
    expect(app.ctx.repos.apiTokens.list()).toHaveLength(1);
  });
});

describe('audit', () => {
  test('records binding and expiry for creation and revocation, never the value', async () => {
    const response = await create({ name: 't', scopes: ['api:read'], project_id: project });
    const { token, secret } = response.json();
    await app.inject({ method: 'DELETE', url: `/api/api-tokens/${token.id}`, cookies });
    const entries = app.ctx.repos.auditLog
      .list()
      .filter((entry) => entry.action.startsWith('api_token.'));
    expect(entries.map((entry) => entry.action).sort()).toEqual([
      'api_token.created',
      'api_token.deleted',
    ]);
    const created = entries.find((entry) => entry.action === 'api_token.created')!;
    expect(created.details).toMatchObject({ project_id: project, expires_at: token.expires_at });
    expect(JSON.stringify(entries)).not.toContain(secret);
  });
});

describe('rate limit', () => {
  test('answers 429 with retry-after above the limit and recovers in the next minute', async () => {
    const limited = await createTestApp({ RUNLANE_TOKEN_RATE_PER_MINUTE: '3' });
    const owner = await loginOwner(limited);
    const { secret } = (
      await limited.inject({
        method: 'POST',
        url: '/api/api-tokens',
        cookies: owner,
        payload: { name: 't', scopes: ['api:read'] },
      })
    ).json();
    const call = () =>
      limited.inject({ url: '/api/projects', headers: { authorization: `Bearer ${secret}` } });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    for (let i = 0; i < 3; i++) expect((await call()).statusCode).toBe(200);
    const blocked = await call();
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    // The session of the owner is not counted.
    expect((await limited.inject({ url: '/api/projects', cookies: owner })).statusCode).toBe(200);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await call()).statusCode).toBe(200);
    await limited.close();
  });

  test('0 turns the limit off', async () => {
    const open = await createTestApp({ RUNLANE_TOKEN_RATE_PER_MINUTE: '0' });
    const owner = await loginOwner(open);
    const { secret } = (
      await open.inject({
        method: 'POST',
        url: '/api/api-tokens',
        cookies: owner,
        payload: { name: 't', scopes: ['api:read'] },
      })
    ).json();
    for (let i = 0; i < 20; i++) {
      const response = await open.inject({
        url: '/api/projects',
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(response.statusCode).toBe(200);
    }
    await open.close();
  });
});

describe('tokens from before the policy', () => {
  test('keep working and show up in the diagnostics', async () => {
    const { repos } = app.ctx;
    const secret = 'wb_legacy-secret-value';
    const { hashToken } = await import('./auth/tokens.ts');
    repos.apiTokens.create({
      name: 'old',
      hash: hashToken(secret),
      scopes: ['api:write'],
      project_id: null,
      expires_at: null,
    });
    const headers = { authorization: `Bearer ${secret}` };
    expect((await app.inject({ url: '/api/projects', headers })).statusCode).toBe(200);
    const snapshot = await readDiagnostics(app.ctx);
    expect(snapshot.tokens).toEqual({
      unlimited: 1,
      globalWrite: 1,
      globalRunner: 0,
      expiringSoon: 0,
    });
    expect(snapshot.notices).toEqual(
      expect.arrayContaining(['tokens_unlimited', 'tokens_global_write']),
    );
    const listed = (await app.inject({ url: '/api/api-tokens', cookies })).json().tokens;
    expect(listed[0].expires_at).toBeNull();
  });

  test('the diagnostics count tokens that expire within 14 days', async () => {
    await create({ name: 't', scopes: ['api:read'], expires_at: inDays(10) });
    const snapshot = await readDiagnostics(app.ctx);
    expect(snapshot.tokens).toEqual({
      unlimited: 0,
      globalWrite: 0,
      globalRunner: 0,
      expiringSoon: 1,
    });
    expect(snapshot.notices).toContain('tokens_expiring');
    expect(snapshot.notices).not.toContain('tokens_unlimited');
  });
});
