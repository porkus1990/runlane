import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { openDatabase } from '@runlane/db';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { MAX_DELAY_SECONDS } from './auth/login-guard.ts';
import { createTestApp, OWNER } from './testing/app.ts';

const lines: string[] = [];
const apps: FastifyInstance[] = [];
const login = (app: FastifyInstance, email: string, password: string, ip = '10.0.0.1') =>
  app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
    remoteAddress: ip,
  });
const ipOf = (n: number) => `10.1.${Math.floor(n / 250)}.${(n % 250) + 1}`;

async function fresh(env: Record<string, string> = {}) {
  const app = await createTestApp(env, { write: (l) => void lines.push(l) });
  apps.push(app);
  return app;
}

beforeEach(() => {
  lines.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
});
afterEach(async () => {
  vi.useRealTimers();
  for (const app of apps.splice(0)) await app.close();
});

describe('login protection', () => {
  test('failures from changing addresses on one account are slowed down', async () => {
    const app = await fresh();
    const statuses: number[] = [];
    for (let i = 0; i < 20; i++)
      statuses.push((await login(app, OWNER.email, 'wrong', ipOf(i))).statusCode);
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses.slice(5).every((s) => s === 429)).toBe(true);
    const blocked = await login(app, OWNER.email, 'wrong', ipOf(99));
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.json().error.code).toBe('auth.login_throttled');
    // the right password is delayed as well while the back-off applies (no oracle)
    expect((await login(app, OWNER.email, OWNER.password, ipOf(100))).statusCode).toBe(429);
  });

  test('a restart (new instance, same database) keeps the counters', async () => {
    const masterKey = randomBytes(32).toString('base64');
    const config = loadConfig({
      RUNLANE_LOG_LEVEL: 'silent',
      RUNLANE_OWNER_EMAIL: OWNER.email,
      RUNLANE_OWNER_PASSWORD: OWNER.password,
      RUNLANE_WEB_DIST: 'does-not-exist',
      RUNLANE_MASTER_KEY: masterKey,
    });
    const db = openDatabase(':memory:');
    const first = await buildApp({ config, db });
    for (let i = 0; i < 6; i++) await login(first, OWNER.email, 'wrong', ipOf(i));
    await first.close();
    const second = await buildApp({ config, db });
    apps.push(second);
    expect((await login(second, OWNER.email, 'wrong', ipOf(50))).statusCode).toBe(429);
  });

  test('the delay ends, a success resets the account counter but not the address counter', async () => {
    const app = await fresh();
    for (let i = 0; i < 5; i++) await login(app, OWNER.email, 'wrong', ipOf(i));
    expect((await login(app, OWNER.email, OWNER.password, ipOf(7))).statusCode).toBe(429);
    vi.setSystemTime(Date.now() + 3000);
    expect((await login(app, OWNER.email, OWNER.password, ipOf(7))).statusCode).toBe(200);
    // account counter is gone: five more failures are allowed again
    for (let i = 0; i < 5; i++)
      expect((await login(app, OWNER.email, 'wrong', ipOf(20 + i))).statusCode).toBe(401);
    // a single address keeps its own counter across the success
    const same = '10.9.9.9';
    for (let i = 0; i < 15; i++) await login(app, `x${i}@example.org`, 'wrong', same);
    expect((await login(app, 'other@example.org', 'wrong', same)).statusCode).toBe(429);
    vi.setSystemTime(Date.now() + 5000);
    await login(app, OWNER.email, OWNER.password, same);
    expect((await login(app, 'other@example.org', 'wrong', same)).statusCode).toBe(401);
  });

  test('unknown e-mail addresses are treated like known ones', async () => {
    const app = await fresh();
    const known: number[] = [];
    const unknown: number[] = [];
    for (let i = 0; i < 8; i++) {
      known.push((await login(app, OWNER.email, 'wrong', ipOf(i))).statusCode);
      unknown.push((await login(app, 'nobody@example.org', 'wrong', ipOf(i + 100))).statusCode);
    }
    expect(unknown).toEqual(known);
    const a = await login(app, OWNER.email, 'wrong', ipOf(200));
    const b = await login(app, 'nobody@example.org', 'wrong', ipOf(201));
    expect(b.statusCode).toBe(a.statusCode);
    expect(b.json().error.code).toBe(a.json().error.code);
  });

  test('the back-off has an upper limit', async () => {
    const app = await fresh();
    const lockedUntil = () =>
      app.ctx.db.$client
        .prepare("select locked_until as u from login_attempts where kind = 'account'")
        .get() as { u: string | null };
    // Wait each delay out and fail again; the delay doubles up to the cap.
    for (let i = 0; i < 14; i++) {
      expect((await login(app, OWNER.email, 'wrong', ipOf(i))).statusCode).toBe(401);
      const until = lockedUntil().u;
      if (until) vi.setSystemTime(Date.parse(until));
    }
    const blocked = await login(app, OWNER.email, 'wrong', ipOf(500));
    expect(blocked.statusCode).toBe(401); // delay just ended
    const next = await login(app, OWNER.email, 'wrong', ipOf(501));
    expect(Number(next.headers['retry-after'])).toBe(MAX_DELAY_SECONDS);
  });

  test('the e-mail field never reaches the audit log or the log (a password typed there)', async () => {
    const app = await fresh();
    const typed = 'Sup3r-Secret-Typed-Here@example.org';
    for (let i = 0; i < 2; i++) await login(app, typed, 'wrong', ipOf(i));
    const entries = app.ctx.repos.auditLog.list();
    const failed = entries.filter((e) => e.action === 'auth.login_failed');
    expect(failed).toHaveLength(2);
    const dump = JSON.stringify(entries) + lines.join('\n');
    expect(dump).not.toContain('Sup3r-Secret');
    expect(dump).not.toContain(typed.toLowerCase());
    const tag = (failed[0]!.details as { email_hash: string }).email_hash;
    expect(tag).toMatch(/^[0-9a-f]{12}$/);
    expect((failed[1]!.details as { email_hash: string }).email_hash).toBe(tag);
  });

  test('stored counters contain neither the address nor the IP', async () => {
    const app = await fresh();
    await login(app, 'Visible@Example.org', 'wrong', '203.0.113.7');
    const rows = JSON.stringify(app.ctx.db.$client.prepare('select * from login_attempts').all());
    expect(rows).not.toMatch(/visible|203\.0\.113/i);
    expect(rows).toContain('account');
  });
});

describe('missing proxy configuration', () => {
  const warnings = () => lines.filter((l) => l.includes('RUNLANE_TRUST_PROXY'));
  const get = (app: FastifyInstance, headers: Record<string, string>) =>
    app.inject({ method: 'GET', url: '/api/auth/status', headers });

  test('warns once on the first forwarded request', async () => {
    const app = await fresh();
    await get(app, {});
    expect(warnings()).toHaveLength(0);
    await get(app, { 'x-forwarded-for': '198.51.100.1' });
    await get(app, { forwarded: 'for=198.51.100.2' });
    expect(warnings()).toHaveLength(1);
  });

  test('stays quiet when the proxy is configured', async () => {
    const app = await fresh({ RUNLANE_TRUST_PROXY: 'loopback' });
    await get(app, { 'x-forwarded-for': '198.51.100.1' });
    expect(warnings()).toHaveLength(0);
  });
});
