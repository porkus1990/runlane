import { afterEach, beforeEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';
import { SESSION_COOKIE } from './auth/session.ts';
import { loadConfig } from './config.ts';
import { runService } from './runs/service.ts';

let app: FastifyInstance;
let owner: Record<string, string>;
let member: string;
let project: string;
let card: string;
let other: string;
const account = { email: 'member@example.org', password: 'test-password-for-test' };
async function login() {
  // The owner-assigned password is temporary; these tests are about project access, not that flow.
  app.ctx.repos.users.update(member, { must_change_password: false });
  const result = await app.inject({ method: 'POST', url: '/api/auth/login', payload: account });
  expect(result.statusCode).toBe(200);
  return { [SESSION_COOKIE]: result.cookies[0]!.value };
}
async function grant(role: string | null) {
  const result = await app.inject({
    method: 'PUT',
    url: '/api/team/' + member + '/projects/' + project,
    cookies: owner,
    payload: { role },
  });
  expect(result.statusCode).toBe(204);
}
beforeEach(async () => {
  app = await createTestApp({ RUNLANE_METRICS_TOKEN: 'x'.repeat(32) });
  owner = await loginOwner(app);
  const created = await app.inject({
    url: '/api/team',
    method: 'POST',
    cookies: owner,
    payload: { ...account, name: 'Team' },
  });
  expect(created.statusCode).toBe(201);
  member = created.json().id;
  async function setup(slug: string) {
    const p = await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies: owner,
      payload: { slug, name: slug },
    });
    const c = await app.inject({
      method: 'POST',
      url: '/api/projects/' + slug + '/cards',
      cookies: owner,
      payload: { title: slug, column_id: p.json().columns[0].id },
    });
    return { id: p.json().project.id, card: c.json().card.id };
  }
  const a = await setup('alpha');
  project = a.id;
  card = a.card;
  other = (await setup('bravo')).card;
});
afterEach(() => app.close());

test.each(['viewer', 'developer', 'lead', 'reviewer'])(
  'project boundaries for %s',
  async (role) => {
    await grant(role);
    const cookies = await login();
    const read = (url: string) => app.inject({ cookies, url });
    expect((await read('/api/projects')).json().projects.map((p: { id: string }) => p.id)).toEqual([
      project,
    ]);
    expect((await read('/api/cards')).json().cards.map((c: { id: string }) => c.id)).toEqual([
      card,
    ]);
    expect((await read('/api/projects/alpha/board')).statusCode).toBe(200);
    expect((await read('/api/workspace')).json().cards.map((c: { id: string }) => c.id)).toEqual([
      card,
    ]);
    for (const op of ['accept', 'merge']) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/cards/' + card + '/pull-request/' + op,
            cookies,
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
    }
    for (const url of [
      '/api/projects/bravo/board',
      '/api/cards/BRAVO-1',
      '/api/cards/' + other + '/comments',
      '/api/audit-log',
      '/api/team',
      '/api/diagnostics',
    ]) {
      expect((await read(url)).statusCode, url).toBe(403);
    }
    const edit = await app.inject({
      method: 'PATCH',
      url: '/api/cards/' + card,
      cookies,
      payload: { title: 'Change' },
    });
    expect(edit.statusCode).toBe(['developer', 'lead'].includes(role) ? 200 : 403);
    const comment = await app.inject({
      method: 'POST',
      url: '/api/cards/' + card + '/comments',
      cookies,
      payload: { body: 'OK' },
    });
    expect(comment.statusCode).toBe(role === 'viewer' ? 403 : 201);
    const run = app.ctx.repos.runs.create({
      card_id: card,
      attempt: 1,
      executor: 'fake',
      prompt: 'test',
    });
    const foreign = app.ctx.repos.runs.create({
      card_id: other,
      attempt: 1,
      executor: 'fake',
      prompt: 'foreign',
    });
    expect((await read('/api/runs')).json().runs).toHaveLength(1);
    expect((await read('/api/runs/' + foreign.id + '/events')).statusCode).toBe(403);
    const approval = app.ctx.repos.approvals.create({
      kind: 'plan',
      run_id: run.id,
      card_id: card,
      request: {},
      expires_at: new Date(Date.now() + 300000).toISOString(),
    });
    expect((await read('/api/approvals/' + approval.id)).json().approval.can_decide).toBe(
      ['lead', 'reviewer'].includes(role),
    );
    await grant(null);
    expect((await read('/api/auth/me')).statusCode).toBe(401);
  },
);
test('independent external approval follows the initiating user through a continuation', async () => {
  await grant('reviewer');
  const cookies = await login();
  app.ctx.repos.projects.update(project, { defaults: { independent_approval: true } });
  const user = app.ctx.repos.users.findByEmail(OWNER.email)!;
  const first = app.ctx.repos.runs.create({
    card_id: card,
    attempt: 1,
    executor: 'fake',
    prompt: 'original',
    status: 'succeeded',
  });
  app.ctx.repos.cardEvents.create({
    card_id: card,
    actor: 'user:' + user.id,
    type: 'run_queued',
    payload: { run_id: first.id },
  });
  const next = app.ctx.repos.runs.create({
    card_id: card,
    attempt: 2,
    executor: 'fake',
    prompt: 'follow',
    status: 'running',
    parent_run_id: first.id,
  });
  const approval = app.ctx.repos.approvals.create({
    kind: 'send',
    run_id: next.id,
    card_id: card,
    request: { hash: 'test', effect: 'external' },
    expires_at: new Date(Date.now() + 300000).toISOString(),
  });
  const decide = (session: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/api/approvals/' + approval.id + '/decision',
      cookies: session,
      payload: { hash: 'test', decision: 'approved' },
    });
  const own = await decide(owner);
  expect(own.json().error.code).toBe('approvals.independent');
  expect(app.ctx.repos.approvals.get(approval.id)?.status).toBe('pending');
  const other = await decide(cookies);
  expect(other.statusCode, other.body).toBe(200);
  expect(app.ctx.repos.approvals.get(approval.id)?.decided_by).toBe('user:' + member);
});

test('disable a member, revoke a single session and preserve the owner', async () => {
  const cookies = await login();
  const otherCookies = await login();
  const sessions = (await app.inject({ url: '/api/auth/sessions', cookies })).json().sessions;
  expect(sessions).toHaveLength(2);
  expect(JSON.stringify(sessions)).not.toContain('token_hash');
  const id = sessions.find((s: { current: boolean }) => !s.current).id;
  const url = '/api/auth/sessions/' + id;
  expect((await app.inject({ url, method: 'DELETE', cookies: owner })).statusCode).toBe(404);
  expect((await app.inject({ url, method: 'DELETE', cookies })).statusCode).toBe(204);
  expect((await app.inject({ url: '/api/auth/me', cookies: otherCookies })).statusCode).toBe(401);
  const disable = (id: string) =>
    app.inject({
      method: 'PATCH',
      url: '/api/team/' + id,
      cookies: owner,
      payload: { disabled: true },
    });
  expect((await disable(app.ctx.repos.users.findByEmail(OWNER.email)!.id)).statusCode).toBe(404);
  expect((await disable(member)).statusCode).toBe(204);
  expect((await app.inject({ url: '/api/auth/me', cookies })).statusCode).toBe(401);
  expect(
    (await app.inject({ method: 'POST', url: '/api/auth/login', payload: account })).statusCode,
  ).toBe(401);
});
test('API and runner tokens stay in one project and cascade on deletion', async () => {
  const token = async (scope: string) =>
    (
      await app.inject({
        method: 'POST',
        url: '/api/api-tokens',
        cookies: owner,
        payload: { name: 'Limited', project_id: project, scopes: [scope] },
      })
    ).json();
  const headers = { authorization: 'Bearer ' + (await token('api:write')).secret };
  expect((await app.inject({ url: '/api/cards/ALPHA-1', headers })).statusCode).toBe(200);
  expect((await app.inject({ url: '/api/cards/BRAVO-1', headers })).statusCode).toBe(403);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        headers,
        payload: { name: 'Z', slug: 'zzz' },
      })
    ).statusCode,
  ).toBe(403);
  const key = await token('runner');
  const runner = app.ctx.repos.runners.create({
    kind: 'remote',
    name: 'limited',
    token_id: key.token.id,
    capabilities: { os: 'linux', labels: [], tools: [], executors: ['fake'] },
    limits: { max_parallel: 1, resources: {} },
  });
  const service = runService(app.ctx);
  const enqueue = (card_id: string) => {
    app.ctx.repos.cards.update(card_id, { agent_config: { executor: 'fake' } });
    return service.enqueue(card_id, { actor: 'system' });
  };
  enqueue(other);
  expect(await service.claim(runner)).toBeNull();
  enqueue(card);
  app.ctx.repos.apiTokens.update(key.token.id, { expires_at: '2000-01-01T00:00:00.000Z' });
  expect(await service.claim(runner)).toBeNull();
  app.ctx.repos.apiTokens.update(key.token.id, { expires_at: null });
  expect((await service.claim(runner))?.card.id).toBe(card);
  app.ctx.repos.projects.delete(project);
  expect(app.ctx.repos.apiTokens.list()).toHaveLength(0);
  expect((await app.inject({ url: '/api/cards', headers })).statusCode).toBe(401);
});
test('project event stream filters other projects and closes on revocation', async () => {
  await grant('viewer');
  const cookies = await login();
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const response = await fetch(url + '/api/events', {
    headers: { cookie: SESSION_COOKIE + '=' + cookies[SESSION_COOKIE] },
    signal: AbortSignal.timeout(3000),
  });
  const reader = response.body!.getReader();
  await reader.read();
  app.ctx.events.publish({ type: 'secret', project_id: 'other', data: 'private' });
  app.ctx.events.publish({ type: 'visible', project_id: project, data: 'mine' });
  const data = new TextDecoder().decode((await reader.read()).value);
  expect(data).toContain('mine');
  expect(data).not.toContain('private');
  await grant(null);
  expect((await reader.read()).done).toBe(true);
});
test('OIDC rejects incomplete settings and password fallback in mandatory mode', async () => {
  expect(() => loadConfig({ RUNLANE_OIDC_REQUIRED: '1' })).toThrow();
  const secured = await createTestApp({
    RUNLANE_PUBLIC_URL: 'https://run.example.org',
    RUNLANE_OIDC_REQUIRED: '1',
    RUNLANE_OIDC_CLIENT_ID: 'test',
    RUNLANE_OIDC_CLIENT_SECRET: 'fixture',
    RUNLANE_OIDC_OWNER_SUB: 'system',
    RUNLANE_OIDC_ISSUER: 'https://id.example.org',
    RUNLANE_OIDC_MFA_ACR: 'strong',
  });
  try {
    expect(
      (await secured.inject({ method: 'POST', url: '/api/auth/login', payload: OWNER })).statusCode,
    ).toBe(403);
    expect((await secured.inject('/api/auth/oidc/callback?code=invalid')).statusCode).toBe(401);
  } finally {
    await secured.close();
  }
});

test('monitoring is authenticated and exports aggregate gauges only', async () => {
  expect((await app.inject('/metrics')).statusCode).toBe(401);
  const metrics = await app.inject({
    url: '/metrics',
    headers: { authorization: 'Bearer ' + 'x'.repeat(32) },
  });
  expect(metrics.statusCode).toBe(200);
  expect(metrics.body).toContain('runlane_runners_online 0');
  expect(metrics.body).toContain('runlane_runs_lost_last_hour 0');
  expect(metrics.body).not.toContain('alpha');
  expect(metrics.body).not.toContain(account.email);
  const first = (await app.inject({ url: '/api/audit-log/export?limit=1', cookies: owner })).json();
  expect(first.entries).toHaveLength(1);
  const second = (
    await app.inject({ url: '/api/audit-log/export?after=' + first.next, cookies: owner })
  ).json();
  expect(second.entries.length).toBeGreaterThan(0);
  expect(second.entries[0].id).not.toBe(first.entries[0].id);
});
test('idle streams end on expiry without another API request', async () => {
  const cookies = await login();
  const row = app.ctx.repos.sessions.forUser(member)[0]!;
  app.ctx.repos.sessions.update(row.id, { expires_at: new Date(Date.now() + 350).toISOString() });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const response = await fetch(url + '/api/events', {
    headers: { cookie: SESSION_COOKIE + '=' + cookies[SESSION_COOKIE] },
    signal: AbortSignal.timeout(3000),
  });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('connected');
  expect((await app.inject({ url: '/api/auth/me', cookies })).statusCode).toBe(401);
});
