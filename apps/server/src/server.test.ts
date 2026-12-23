import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { loadConfig } from './config.ts';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';

let app: FastifyInstance;
beforeEach(async () => {
  app = await createTestApp();
});
afterEach(() => app.close());

test('/health is public', async () => {
  const response = await app.inject('/health');
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'ok' });
});

test('unknown paths answer in the error format', async () => {
  const response = await app.inject('/api/nothing');
  expect(response.statusCode).toBe(404);
  expect(response.json().error.code).toBe('common.not_found');
});

describe('login', () => {
  test('passwords are stored as argon2id', () => {
    expect(app.ctx.repos.users.findByEmail(OWNER.email)?.password_hash).toMatch(/^\$argon2id\$/);
  });

  test('login, me, logout', async () => {
    expect((await app.inject('/api/auth/me')).statusCode).toBe(401);

    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER });
    expect(login.cookies[0]).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

    const cookies = await loginOwner(app);
    const me = await app.inject({ url: '/api/auth/me', cookies });
    expect(me.json().user).toMatchObject({ email: OWNER.email, role: 'owner' });
    expect(me.json().user).not.toHaveProperty('password_hash');

    await app.inject({ method: 'POST', url: '/api/auth/logout', cookies });
    expect((await app.inject({ url: '/api/auth/me', cookies })).statusCode).toBe(401);
  });

  test('wrong password and unknown address answer identically', async () => {
    const attempt = (email: string) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password: 'wrong-password' },
      });
    const wrong = await attempt(OWNER.email);
    const unknown = await attempt('nobody@example.org');
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error).toEqual(unknown.json().error);
    expect(wrong.json().error.code).toBe('auth.invalid_credentials');
  });

  test('is rate limited', async () => {
    let status = 0;
    for (let i = 0; i < 20; i++) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: `nobody${i}@example.org`, password: 'wrong-password-123' },
      });
      status = response.statusCode;
    }
    expect(status).toBe(429);
  });

  test('rejects foreign origins', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: OWNER,
      headers: { origin: 'https://evil.example', host: 'localhost:4317' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('auth.bad_origin');
  });

  test('invalid input is a validation error', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: {} });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('common.validation');
  });
});

describe('first start', () => {
  test('the owner is created once through the setup token', async () => {
    const token = 'setup-token-for-tests';
    const fresh = await createTestApp({
      RUNLANE_OWNER_EMAIL: '',
      RUNLANE_SETUP_TOKEN: token,
    });
    const setup = (payload: object) =>
      fresh.inject({ method: 'POST', url: '/api/auth/setup', payload });
    const owner = { email: 'Neu@example.org', name: 'Neu', password: 'long-enough-password' };

    expect((await fresh.inject('/api/auth/status')).json()).toEqual({ setup_required: true });
    expect((await setup({ ...owner, token: 'wrong' })).statusCode).toBe(403);
    const created = await setup({ ...owner, token });
    expect(created.statusCode).toBe(201);
    expect(created.cookies).toHaveLength(1);
    expect((await setup({ ...owner, token })).statusCode).toBe(409);
    expect((await fresh.inject('/api/auth/status')).json()).toEqual({ setup_required: false });
    expect(fresh.ctx.repos.users.findByEmail('neu@example.org')).toBeDefined();
    await fresh.close();
  });
});

describe('API tokens', () => {
  async function createToken(scopes: string[]) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies: await loginOwner(app),
      payload: { name: 't', scopes, allow_global: scopes.includes('runner') },
    });
    expect(response.statusCode).toBe(201);
    const { secret, token } = response.json();
    return { id: token.id as string, headers: { authorization: `Bearer ${secret}` }, secret };
  }

  test('are shown once, stored hashed, checked by scope and can be revoked', async () => {
    app.get('/api/probe', async () => ({ ok: true }));
    app.post('/api/probe', async () => ({ ok: true }));
    const reader = await createToken(['api:read']);
    const runner = await createToken(['runner']);
    expect(reader.secret).toMatch(/^rl_/);
    expect(app.ctx.repos.apiTokens.get(reader.id)?.hash).not.toContain(reader.secret);

    const get = (headers: Record<string, string>) => app.inject({ url: '/api/probe', headers });
    expect((await get(reader.headers)).statusCode).toBe(200);
    expect((await get(runner.headers)).statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'POST', url: '/api/probe', headers: reader.headers })).statusCode,
    ).toBe(403);
    // Tokens cannot manage tokens.
    expect((await app.inject({ url: '/api/api-tokens', headers: reader.headers })).statusCode).toBe(
      403,
    );

    const cookies = await loginOwner(app);
    const list = await app.inject({ url: '/api/api-tokens', cookies });
    expect(list.body).not.toContain('hash');
    await app.inject({ method: 'DELETE', url: `/api/api-tokens/${reader.id}`, cookies });
    expect((await get(reader.headers)).statusCode).toBe(401);
  });
});

test('live events arrive over SSE', async () => {
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const cookies = await loginOwner(app);
  const cookie = Object.entries(cookies)
    .map(([key, value]) => `${key}=${value}`)
    .join('; ');
  const response = await fetch(`${address}/api/events`, { headers: { cookie } });
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  const reader = response.body!.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  expect(await read()).toContain('connected');
  app.ctx.events.publish({ type: 'card.moved', project_id: null, data: 1 });
  expect(await read()).toBe('data: {"type":"card.moved","project_id":null,"data":1}\n\n');
  await app.inject({ method: 'POST', url: '/api/auth/logout', cookies });
  expect((await reader.read()).done).toBe(true);
  await reader.cancel();
});

test('secrets never reach the log', async () => {
  const lines: string[] = [];
  const logged = await createTestApp({}, { write: (line) => lines.push(line) });
  const token = 'ghp_' + 'x'.repeat(36);
  logged.ctx.redactor.addSecret('registered-secret-value');
  logged.log.info({ password: 'plain', note: `${token} registered-secret-value` }, token);
  await logged.close();
  const output = lines.join('');
  expect(output).toContain('[redacted]');
  expect(output).not.toContain(token);
  expect(output).not.toContain('registered-secret-value');
  expect(output).not.toContain('plain');
});

test('configuration errors are reported', () => {
  expect(() => loadConfig({ WERKBANK_PORT: 'x' })).toThrow(/RUNLANE_PORT/);
  expect(loadConfig({}).embeddedRunner).toBe(false);
  expect(loadConfig({ RUNLANE_EMBEDDED_RUNNER: '1' }).embeddedRunner).toBe(true);
  expect(() => loadConfig({ RUNLANE_EMBEDDED_RUNNER: 'yes' })).toThrow();
  expect(loadConfig({}).port).toBe(4317);
});
