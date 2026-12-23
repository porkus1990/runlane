import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PASSWORD_MAX_LENGTH, passwordProblem } from './auth/password-policy.ts';
import { SESSION_COOKIE } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';

const MEMBER = { email: 'member@example.org', password: 'first-temporary-password' };
const NEW_PASSWORD = 'a-brand-new-passphrase';
const logLines: string[] = [];

let app: FastifyInstance;
let owner: Record<string, string>;
let memberId: string;

async function loginAs(email: string, password: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
  });
  const cookie = response.cookies.find((c) => c.name === SESSION_COOKIE);
  const cookies: Record<string, string> = cookie ? { [SESSION_COOKIE]: cookie.value } : {};
  return { response, cookies };
}
const post = (url: string, payload: object, cookies?: Record<string, string>) =>
  app.inject({ method: 'POST', url, payload, ...(cookies ? { cookies } : {}) });
async function issueLink(): Promise<{ token: string; url: string }> {
  const response = await post(`/api/team/${memberId}/reset-link`, {}, owner);
  expect(response.statusCode).toBe(201);
  const { url } = response.json<{ url: string }>();
  return { url, token: new URL(url).hash.replace('#token=', '') };
}

beforeEach(async () => {
  logLines.length = 0;
  app = await createTestApp({}, { write: (line) => void logLines.push(line) });
  owner = await loginOwner(app);
  const created = await post('/api/team', { ...MEMBER, name: 'Member' }, owner);
  expect(created.statusCode).toBe(201);
  memberId = created.json().id;
});
afterEach(() => app.close());

describe('password policy', () => {
  test('length, common passwords and the e-mail address are rejected', () => {
    const mail = 'someone@example.org';
    expect(passwordProblem('short-one', mail)).toBe('too_short');
    expect(passwordProblem('x'.repeat(PASSWORD_MAX_LENGTH + 1), mail)).toBe('too_long');
    expect(passwordProblem('x'.repeat(PASSWORD_MAX_LENGTH), mail)).toBeNull();
    expect(passwordProblem('Password123456', mail)).toBe('too_common');
    expect(passwordProblem('iloveyou!!!!!!!', mail)).toBe('too_common');
    expect(passwordProblem('SomeOne@Example.org', mail)).toBe('is_email');
    expect(passwordProblem('correct-horse-staple-battery', mail)).toBeNull();
  });
});

describe('owner assigns a password', () => {
  test('a weak password is refused when creating a member', async () => {
    const weak = await post(
      '/api/team',
      { name: 'W', email: 'w@example.org', password: 'qwertyuiop12' },
      owner,
    );
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error.code).toBe('auth.password_too_common');
  });

  test('must_change_password blocks everything except change, logout and me', async () => {
    const { response, cookies } = await loginAs(MEMBER.email, MEMBER.password);
    expect(response.statusCode).toBe(200);
    const me = await app.inject({ url: '/api/auth/me', cookies });
    expect(me.json().user.must_change_password).toBe(true);
    for (const url of ['/api/projects', '/api/cards', '/api/auth/sessions', '/api/events']) {
      const blocked = await app.inject({ url, cookies });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().error.code).toBe('auth.password_change_required');
    }
    const changed = await post(
      '/api/auth/password',
      { current_password: MEMBER.password, new_password: NEW_PASSWORD },
      cookies,
    );
    expect(changed.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/projects', cookies })).statusCode).toBe(200);
    const after = await app.inject({ url: '/api/auth/me', cookies });
    expect(after.json().user.must_change_password).toBe(false);
  });

  test('logout still works while a change is required', async () => {
    const { cookies } = await loginAs(MEMBER.email, MEMBER.password);
    expect((await post('/api/auth/logout', {}, cookies)).statusCode).toBe(200);
  });

  test('accounts created before the field existed are not forced', async () => {
    const existing = app.ctx.repos.users.get(memberId)!;
    expect(existing.must_change_password).toBe(true);
    app.ctx.repos.users.update(memberId, { must_change_password: false });
    const { cookies } = await loginAs(MEMBER.email, MEMBER.password);
    expect((await app.inject({ url: '/api/projects', cookies })).statusCode).toBe(200);
  });
});

describe('changing the own password', () => {
  test('needs the old password and follows the rules', async () => {
    const { cookies } = await loginAs(MEMBER.email, MEMBER.password);
    const send = (current_password: string, new_password: string) =>
      post('/api/auth/password', { current_password, new_password }, cookies);
    const wrong = await send('not-my-password', NEW_PASSWORD);
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe('auth.invalid_current_password');
    expect((await send(MEMBER.password, 'too-short')).json().error.code).toBe(
      'auth.password_too_short',
    );
    expect((await send(MEMBER.password, 'password123456')).json().error.code).toBe(
      'auth.password_too_common',
    );
    expect((await send(MEMBER.password, MEMBER.email)).json().error.code).toBe(
      'auth.password_is_email',
    );
    expect((await send(MEMBER.password, MEMBER.password)).json().error.code).toBe(
      'auth.password_unchanged',
    );
    expect((await post('/api/auth/password', { current_password: 'x' }, cookies)).statusCode).toBe(
      400,
    );
    // Nothing changed so far.
    expect((await loginAs(MEMBER.email, MEMBER.password)).response.statusCode).toBe(200);
  });

  test('requires a session', async () => {
    const response = await post('/api/auth/password', {
      current_password: 'x',
      new_password: NEW_PASSWORD,
    });
    expect(response.statusCode).toBe(401);
  });

  test('other sessions end, the current one stays, the audit has no secrets', async () => {
    const here = await loginAs(MEMBER.email, MEMBER.password);
    const elsewhere = await loginAs(MEMBER.email, MEMBER.password);
    const changed = await post(
      '/api/auth/password',
      { current_password: MEMBER.password, new_password: NEW_PASSWORD },
      here.cookies,
    );
    expect(changed.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', cookies: elsewhere.cookies })).statusCode).toBe(
      401,
    );
    expect((await app.inject({ url: '/api/auth/me', cookies: here.cookies })).statusCode).toBe(200);
    expect((await loginAs(MEMBER.email, MEMBER.password)).response.statusCode).toBe(401);
    expect((await loginAs(MEMBER.email, NEW_PASSWORD)).response.statusCode).toBe(200);
    const audit = app.ctx.repos.auditLog.list();
    expect(audit.some((e) => e.action === 'auth.password_changed')).toBe(true);
    const dump = JSON.stringify(audit) + logLines.join('');
    for (const secret of [MEMBER.password, NEW_PASSWORD]) expect(dump).not.toContain(secret);
  });
});

describe('reset link', () => {
  test('full flow: issue, redeem once, sessions end, flag cleared', async () => {
    const old = await loginAs(MEMBER.email, MEMBER.password);
    const { token, url } = await issueLink();
    expect(url).toContain('/reset#token=');
    const stored = app.ctx.repos.passwordResets.findByHash(hashToken(token));
    expect(stored?.token_hash).toBe(hashToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);

    const used = await post('/api/auth/reset', { token, new_password: NEW_PASSWORD });
    expect(used.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/auth/me', cookies: old.cookies })).statusCode).toBe(401);
    expect((await loginAs(MEMBER.email, MEMBER.password)).response.statusCode).toBe(401);
    const fresh = await loginAs(MEMBER.email, NEW_PASSWORD);
    expect(fresh.response.statusCode).toBe(200);
    expect(app.ctx.repos.users.get(memberId)?.must_change_password).toBe(false);
    expect((await app.inject({ url: '/api/projects', cookies: fresh.cookies })).statusCode).toBe(
      200,
    );

    const actions = app.ctx.repos.auditLog.list().map((e) => e.action);
    expect(actions).toContain('auth.password_reset_issued');
    expect(actions).toContain('auth.password_reset_used');
    const dump = JSON.stringify(app.ctx.repos.auditLog.list()) + logLines.join('');
    for (const secret of [token, NEW_PASSWORD, MEMBER.password]) expect(dump).not.toContain(secret);
  });

  test('a used link fails, answering like an unknown or expired one', async () => {
    const { token } = await issueLink();
    expect((await post('/api/auth/reset', { token, new_password: NEW_PASSWORD })).statusCode).toBe(
      200,
    );
    const reused = await post('/api/auth/reset', {
      token,
      new_password: 'another-fresh-passphrase',
    });
    const unknown = await post('/api/auth/reset', {
      token: 'x'.repeat(43),
      new_password: NEW_PASSWORD,
    });

    const expired = await issueLink();
    const row = app.ctx.repos.passwordResets.findByHash(hashToken(expired.token))!;
    app.ctx.repos.passwordResets.update(row.id, {
      expires_at: new Date(Date.now() - 1000).toISOString(),
    });
    const late = await post('/api/auth/reset', {
      token: expired.token,
      new_password: NEW_PASSWORD,
    });

    for (const response of [reused, unknown, late]) {
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toEqual(unknown.json().error);
    }
    expect(unknown.json().error.code).toBe('auth.invalid_reset');
    expect((await loginAs(MEMBER.email, 'another-fresh-passphrase')).response.statusCode).toBe(401);
  });

  test('a weak password does not use up the link', async () => {
    const { token } = await issueLink();
    const weak = await post('/api/auth/reset', { token, new_password: 'password123456' });
    expect(weak.json().error.code).toBe('auth.password_too_common');
    expect((await post('/api/auth/reset', { token, new_password: NEW_PASSWORD })).statusCode).toBe(
      200,
    );
  });

  test('expires after one hour and a new link replaces the old one', async () => {
    const first = await issueLink();
    const { expires_at } = app.ctx.repos.passwordResets.findByHash(hashToken(first.token))!;
    const minutes = (Date.parse(expires_at) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(59);
    expect(minutes).toBeLessThanOrEqual(60);
    const second = await issueLink();
    expect(
      (await post('/api/auth/reset', { token: first.token, new_password: NEW_PASSWORD }))
        .statusCode,
    ).toBe(400);
    expect(
      (await post('/api/auth/reset', { token: second.token, new_password: NEW_PASSWORD }))
        .statusCode,
    ).toBe(200);
  });

  test('only the owner may issue links, only for members', async () => {
    const { cookies } = await loginAs(MEMBER.email, NEW_PASSWORD).then(async (login) => {
      if (login.response.statusCode === 200) return login;
      app.ctx.repos.users.update(memberId, { must_change_password: false });
      return loginAs(MEMBER.email, MEMBER.password);
    });
    expect((await post(`/api/team/${memberId}/reset-link`, {}, cookies)).statusCode).toBe(403);
    expect((await post(`/api/team/${memberId}/reset-link`, {})).statusCode).toBe(401);
    const ownerId = app.ctx.repos.users.findByEmail(OWNER.email)!.id;
    expect((await post(`/api/team/${ownerId}/reset-link`, {}, owner)).statusCode).toBe(404);
    expect((await post('/api/team/unknown/reset-link', {}, owner)).statusCode).toBe(404);
  });

  test('redeeming is rate limited like login', async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) {
      last = (await post('/api/auth/reset', { token: 'x'.repeat(43), new_password: NEW_PASSWORD }))
        .statusCode;
    }
    expect(last).toBe(429);
  });
});
