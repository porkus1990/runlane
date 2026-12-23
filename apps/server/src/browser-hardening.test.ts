import { afterEach, describe, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { HOST_SESSION_COOKIE, LEGACY_SESSION_COOKIE, SESSION_COOKIE } from './auth/session.ts';
import { isTrustedOrigin } from './auth/origin.ts';
import { loadConfig, parseOrigins } from './config.ts';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';

const PUBLIC = 'https://runlane.example.org';
const apps: FastifyInstance[] = [];
async function make(env: Record<string, string> = {}) {
  const app = await createTestApp(env);
  apps.push(app);
  return app;
}
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('response headers', () => {
  test('https public URL: HSTS without preload and the fixed browser policies', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: PUBLIC });
    const { headers } = await app.inject({ method: 'GET', url: '/health' });
    expect(headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(headers['permissions-policy']).toContain('camera=()');
    expect(headers['permissions-policy']).toContain('microphone=()');
    expect(headers['permissions-policy']).toContain('geolocation=()');
    expect(headers['permissions-policy']).toContain('payment=()');
    expect(headers['content-security-policy']).toContain("script-src 'self';");
  });

  test('http public URL: no HSTS', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: 'http://localhost:4317' });
    const { headers } = await app.inject({ method: 'GET', url: '/health' });
    expect(headers['strict-transport-security']).toBeUndefined();
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
  });
});

describe('session cookie', () => {
  const login = (app: FastifyInstance) =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER });

  test('https: __Host- name with the required attributes, legacy cookie deleted', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: PUBLIC });
    const response = await login(app);
    const cookie = response.cookies.find((c) => c.name === HOST_SESSION_COOKIE)!;
    expect(cookie.value.length).toBeGreaterThan(20);
    expect(cookie).toMatchObject({ path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
    expect(cookie.domain).toBeUndefined();
    const legacy = response.cookies.find((c) => c.name === SESSION_COOKIE)!;
    const werkbank = response.cookies.find((c) => c.name === LEGACY_SESSION_COOKIE)!;
    expect(werkbank.value).toBe('');
    expect(legacy.value).toBe('');
    expect(legacy.maxAge === 0 || legacy.expires!.getTime() < Date.now()).toBe(true);
  });

  test('http: the name without prefix', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: 'http://localhost:4317' });
    const response = await login(app);
    const own = response.cookies.find((c) => c.name === SESSION_COOKIE)!;
    expect(own.value.length).toBeGreaterThan(20);
    expect(own.secure).toBeFalsy();
    // The cookie of the Werkbank era is never written.
    expect(response.cookies.find((c) => c.name === LEGACY_SESSION_COOKIE)).toBeUndefined();
  });

  test('https: a session in the legacy cookie is still accepted, the new one wins', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: PUBLIC });
    const value = (await loginOwner(app))[HOST_SESSION_COOKIE]!;
    const me = (cookies: Record<string, string>) =>
      app.inject({ method: 'GET', url: '/api/auth/me', cookies });
    expect((await me({ [SESSION_COOKIE]: value })).statusCode).toBe(200);
    expect((await me({ [HOST_SESSION_COOKIE]: value })).statusCode).toBe(200);
    const mixed = await me({ [HOST_SESSION_COOKIE]: value, [SESSION_COOKIE]: 'junk' });
    expect(mixed.statusCode).toBe(200);
    expect((await me({ [HOST_SESSION_COOKIE]: 'junk' })).statusCode).toBe(401);
  });

  test('logout clears both names', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: PUBLIC });
    const cookies = await loginOwner(app);
    const response = await app.inject({ method: 'POST', url: '/api/auth/logout', cookies });
    const names = response.cookies.map((c) => c.name).sort();
    expect(names).toEqual([HOST_SESSION_COOKIE, LEGACY_SESSION_COOKIE, SESSION_COOKIE].sort());
  });
});

describe('origin check', () => {
  const write = (
    app: FastifyInstance,
    cookies: Record<string, string> | undefined,
    headers: Record<string, string>,
  ) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      ...(cookies ? { cookies } : {}),
      headers,
    });

  test('a forged Host with a matching Origin is refused', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: PUBLIC });
    const cookies = await loginOwner(app);
    const response = await write(app, cookies, {
      host: 'evil.example',
      origin: 'https://evil.example',
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('auth.bad_origin');
  });

  test('a foreign origin is refused, the public origin is accepted', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: PUBLIC });
    const cookies = await loginOwner(app);
    expect((await write(app, cookies, { origin: 'https://other.example' })).statusCode).toBe(403);
    expect((await write(app, cookies, { origin: 'null' })).statusCode).toBe(403);
    expect((await write(app, cookies, { origin: PUBLIC })).statusCode).toBe(200);
  });

  test('no Origin with a session cookie is refused for writes, not for reads', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: PUBLIC });
    const cookies = await loginOwner(app);
    const refused = await write(app, cookies, { origin: '' });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error.code).toBe('auth.bad_origin');
    const read = await app.inject({ method: 'GET', url: '/api/auth/me', cookies });
    expect(read.statusCode).toBe(200);
  });

  test('an API token needs no Origin', async () => {
    const app = await make({ RUNLANE_PUBLIC_URL: PUBLIC });
    const cookies = await loginOwner(app);
    const project = await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { slug: 'tok', name: 'Token' },
    });
    const created = await app.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies,
      payload: {
        name: 'ci',
        scopes: ['api:read', 'api:write'],
        project_id: project.json().project.id,
      },
    });
    expect(created.statusCode).toBe(201);
    const authorization = `Bearer ${created.json().secret}`;
    const noOrigin = await app.inject({
      method: 'POST',
      url: '/api/projects/tok/cards',
      headers: { authorization },
      payload: { column_id: project.json().columns[0].id, title: 'From a token' },
    });
    expect(noOrigin.statusCode).toBeLessThan(300);
  });

  test('RUNLANE_ALLOWED_ORIGINS adds an origin', async () => {
    const app = await make({
      RUNLANE_PUBLIC_URL: PUBLIC,
      RUNLANE_ALLOWED_ORIGINS: 'https://alt.example.org, http://10.0.0.5:8080',
    });
    const cookies = await loginOwner(app);
    expect((await write(app, cookies, { origin: 'https://alt.example.org' })).statusCode).toBe(200);
    const again = await loginOwner(app);
    expect((await write(app, again, { origin: 'https://nope.example.org' })).statusCode).toBe(403);
  });

  test('loopback development: same loopback host works, a public name does not', async () => {
    const app = await make();
    const cookies = await loginOwner(app);
    expect(
      (await write(app, cookies, { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173' }))
        .statusCode,
    ).toBe(200);
    const again = await loginOwner(app);
    const forged = await write(app, again, { host: 'evil.example', origin: 'http://evil.example' });
    expect(forged.statusCode).toBe(403);
  });
});

describe('isTrustedOrigin (also used by the terminal WebSocket)', () => {
  const config = (env: Record<string, string>) =>
    loadConfig({ RUNLANE_OWNER_EMAIL: '', RUNLANE_LOG_LEVEL: 'silent', ...env });

  test('public deployment: only publicUrl and the allowlist, never the Host header', () => {
    const c = config({
      RUNLANE_PUBLIC_URL: PUBLIC,
      RUNLANE_ALLOWED_ORIGINS: 'https://alt.example',
    });
    expect(isTrustedOrigin(c, PUBLIC, 'x')).toBe(true);
    expect(isTrustedOrigin(c, 'https://alt.example', 'x')).toBe(true);
    expect(isTrustedOrigin(c, 'https://evil.example', 'evil.example')).toBe(false);
    expect(isTrustedOrigin(c, 'http://localhost:4317', 'localhost:4317')).toBe(false);
    expect(isTrustedOrigin(c, undefined, 'x')).toBe(false);
    expect(isTrustedOrigin(c, 'ftp://runlane.example.org', 'x')).toBe(false);
  });

  test('origin list validation', () => {
    expect(parseOrigins('https://a.example, http://b.example:8080')).toEqual([
      'https://a.example',
      'http://b.example:8080',
    ]);
    expect(parseOrigins('https://a.example/path')).toBeNull();
    expect(parseOrigins('javascript:alert(1)')).toBeNull();
    expect(parseOrigins('a.example')).toBeNull();
    expect(() => config({ RUNLANE_ALLOWED_ORIGINS: 'ftp://x.example' })).toThrow();
  });
});
