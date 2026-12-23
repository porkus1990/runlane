import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { ACTIVITY_WRITE_MS } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';

const UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';
let app: FastifyInstance;

async function login(
  email = OWNER.email,
  password = OWNER.password,
  ip = '203.0.113.77',
): Promise<Record<string, string>> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
    headers: { 'user-agent': UA },
    remoteAddress: ip,
  });
  const cookie = response.cookies.find((c) => c.value !== '')!;
  return { [cookie.name]: cookie.value };
}
const me = (cookies: Record<string, string>) => app.inject({ url: '/api/auth/me', cookies });

afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

describe('idle timeout', () => {
  beforeEach(async () => {
    app = await createTestApp({ RUNLANE_SESSION_IDLE_MINUTES: '10' });
  });

  test('inactivity ends the session; activity extends it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const cookies = await loginOwner(app);
    vi.advanceTimersByTime(9 * 60_000);
    expect((await me(cookies)).statusCode).toBe(200);
    vi.advanceTimersByTime(9 * 60_000); // 18 min since login, 9 since the last request
    expect((await me(cookies)).statusCode).toBe(200);
    vi.advanceTimersByTime(10 * 60_000);
    expect((await me(cookies)).statusCode).toBe(401);
    expect(app.ctx.repos.sessions.list()).toHaveLength(0);
  });

  test('an idle session also closes its live connection', async () => {
    await loginOwner(app);
    vi.useFakeTimers();
    const row = app.ctx.repos.sessions.list()[0]!;
    const user = app.ctx.repos.users.get(row.user_id)!;
    const { password_hash: _h, passkeys: _p, ...publicUser } = user;
    const close = vi.fn();
    app.ctx.live.watch({ kind: 'session', sessionId: row.id, user: publicUser }, app.ctx, close);
    vi.advanceTimersByTime(9 * 60_000);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2 * 60_000);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('writes to the session table are limited to once a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const cookies = await loginOwner(app);
    const id = app.ctx.repos.sessions.list()[0]!.id;
    const stamp = () => app.ctx.repos.sessions.get(id)!.last_used_at;
    const first = stamp();
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(5_000);
      await me(cookies);
    }
    expect(stamp()).toBe(first);
    vi.advanceTimersByTime(ACTIVITY_WRITE_MS);
    await me(cookies);
    expect(stamp()).not.toBe(first);
  });
});

test('idle timeout 0 switches it off; out-of-range values are refused', async () => {
  app = await createTestApp({ RUNLANE_SESSION_IDLE_MINUTES: '0' });
  vi.useFakeTimers({ toFake: ['Date'] });
  const cookies = await loginOwner(app);
  vi.advanceTimersByTime(10 * 3_600_000);
  expect((await me(cookies)).statusCode).toBe(200);
  await app.close();
  for (const bad of ['4', '10081', '-1', 'x']) {
    await expect(createTestApp({ RUNLANE_SESSION_IDLE_MINUTES: bad })).rejects.toThrow();
  }
  app = await createTestApp({ RUNLANE_SESSION_IDLE_MINUTES: '5' });
  expect(app.ctx.config.sessionIdleMinutes).toBe(5);
});

describe('session list', () => {
  beforeEach(async () => {
    app = await createTestApp();
  });

  test('shows device, last use, current marker; no tokens, hashes or full address', async () => {
    const a = await login();
    await login();
    const response = await app.inject({ url: '/api/auth/sessions', cookies: a });
    const list = response.json().sessions as Array<Record<string, unknown>>;
    expect(list).toHaveLength(2);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    expect(list[0]).toMatchObject({ device: 'Firefox / Linux', ip_prefix: '203.0.113.0/24' });
    expect(typeof list[0]!.last_used_at).toBe('string');
    const body = response.body;
    expect(body).not.toContain('token_hash');
    expect(body).not.toContain('203.0.113.77');
    expect(body).not.toContain('Gecko');
    for (const cookie of Object.values(a)) {
      expect(body).not.toContain(cookie);
      expect(body).not.toContain(hashToken(cookie));
    }
    const row = app.ctx.repos.sessions.list()[0]!;
    expect(JSON.stringify(row)).not.toContain('203.0.113.77');
    expect(JSON.stringify(row)).not.toContain('Gecko');
  });

  test('only the own sessions are visible and revocable', async () => {
    const owner = await loginOwner(app);
    const created = await app.inject({
      method: 'POST',
      url: '/api/team',
      cookies: owner,
      payload: { name: 'M', email: 'm@example.org', password: 'member-long-password-1' },
    });
    expect(created.statusCode).toBe(201);
    app.ctx.repos.users.update(created.json().member?.id ?? created.json().id, {
      must_change_password: false,
    });
    const member = await login('m@example.org', 'member-long-password-1');
    const ownerList = (await app.inject({ url: '/api/auth/sessions', cookies: owner })).json();
    const memberList = (await app.inject({ url: '/api/auth/sessions', cookies: member })).json();
    expect(ownerList.sessions).toHaveLength(1);
    expect(memberList.sessions).toHaveLength(1);
    const foreign = ownerList.sessions[0].id;
    const attempt = await app.inject({
      method: 'DELETE',
      url: '/api/auth/sessions/' + foreign,
      cookies: member,
    });
    expect(attempt.statusCode).toBe(404);
    // "revoke others" of the member never touches the owner's session
    await app.inject({ method: 'DELETE', url: '/api/auth/sessions', cookies: member });
    expect((await me(owner)).statusCode).toBe(200);
  });

  test('revoking the others keeps the current session', async () => {
    const current = await login();
    const other = await login();
    const third = await login();
    const response = await app.inject({
      method: 'DELETE',
      url: '/api/auth/sessions',
      cookies: current,
    });
    expect(response.statusCode).toBe(204);
    expect((await me(current)).statusCode).toBe(200);
    expect((await me(other)).statusCode).toBe(401);
    expect((await me(third)).statusCode).toBe(401);
    expect(
      (await app.inject({ url: '/api/auth/sessions', cookies: current })).json().sessions,
    ).toHaveLength(1);
    const audit = app.ctx.repos.auditLog.list().map((e) => e.action);
    expect(audit).toContain('session.revoked_others');
  });

  test('requires a login', async () => {
    expect((await app.inject({ method: 'DELETE', url: '/api/auth/sessions' })).statusCode).toBe(
      401,
    );
  });
});
