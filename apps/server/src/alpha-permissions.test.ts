import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { SESSION_COOKIE } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'alpha-permissions-'));
  app = await createTestApp({ RUNLANE_DATA: dataDir });
});
afterEach(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

function memberCookies() {
  const marker = 'synthetic-alpha-permission-member';
  const user = app.ctx.repos.users.create({
    role: 'member',
    email: 'member@example.org',
    name: marker,
    password_hash: 'unused',
    passkeys: [],
  });
  const session = 'synthetic-member-session-token';
  app.ctx.repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken(session),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  return { [SESSION_COOKIE]: session };
}

async function createToken(cookies: Record<string, string>, scopes: string[]) {
  const reply = await app.inject({
    method: 'POST',
    url: '/api/api-tokens',
    cookies,
    // Global write and global runner access need separate confirmations (HS-4).
    payload: {
      name: 'synthetic-alpha-permission-token',
      scopes,
      confirm_global_write: true,
      allow_global: scopes.includes('runner'),
    },
  });
  expect(reply.statusCode).toBe(201);
  return { authorization: `Bearer ${reply.json().secret as string}` };
}

test('both diagnostics routes require an owner session', async () => {
  const ownerCookies = await loginOwner(app);
  const marker = 'synthetic-alpha-permission-member';
  const member = memberCookies();
  const apiToken = await createToken(ownerCookies, ['api:read', 'api:write']);
  const runnerToken = await createToken(ownerCookies, ['runner']);
  for (const url of ['/api/diagnostics', '/api/diagnostics/export']) {
    const allowed = await app.inject({ url, cookies: ownerCookies });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.body).not.toContain(marker);
    const anonymous = await app.inject({ url });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.body).not.toContain(marker);
    const memberResponse = await app.inject({ url, cookies: member });
    expect(memberResponse.statusCode).toBe(403);
    expect(memberResponse.body).not.toContain(marker);
    for (const token of [apiToken, runnerToken]) {
      const denied = await app.inject({ url, headers: token });
      expect(denied.statusCode).toBe(403);
      expect(denied.body).not.toContain(marker);
    }
  }
});

test('the diagnostics export exposes exactly the agreed fields', async () => {
  const cookies = await loginOwner(app);
  const result = await app.inject({ url: '/api/diagnostics/export', cookies });
  expect(result.statusCode).toBe(200);
  expect(Object.keys(result.json()).sort()).toEqual([
    'backupState',
    'checkedAt',
    'db',
    'environment',
    'git',
    'node',
    'notices',
    'platform',
    'runs24h',
    'schema',
    'version',
  ]);
});

test('settings, review, approvals and run control enforce the Alpha owner policy', async () => {
  const owner = await loginOwner(app);
  const member = memberCookies();
  const read = await createToken(owner, ['api:read']);
  const write = await createToken(owner, ['api:write']);
  const runner = await createToken(owner, ['runner']);
  const fixture = '01JF0000000000000000000000';
  // A 404 for a valid synthetic identifier shows that the request passed authorization.
  const routes = [
    {
      method: 'POST',
      url: `/api/cards/${fixture}/pull-request/accept`,
      payload: {
        sha: '123abc',
        base: 'main',
        checks: 'success',
        url: 'https://github.com/example/demo/pull/1',
      },
      expected: [401, 404, 403, 403, 403, 403],
    },
    { method: 'GET', url: '/api/connections', expected: [401, 200, 403, 403, 403, 403] },
    {
      method: 'PATCH',
      url: '/api/automation',
      payload: { paused: true },
      expected: [401, 200, 403, 403, 403, 403],
    },
    {
      method: 'GET',
      url: `/api/cards/${fixture}/pull-request/review`,
      expected: [401, 404, 403, 403, 403, 403],
    },
    {
      method: 'GET',
      url: `/api/cards/${fixture}/pull-request/merge`,
      expected: [401, 404, 403, 403, 403, 403],
    },
    { method: 'GET', url: '/api/api-tokens', expected: [401, 200, 403, 403, 403, 403] },
    {
      method: 'POST',
      url: `/api/approvals/${fixture}/resume`,
      expected: [401, 404, 403, 403, 403, 403],
    },
    { method: 'GET', url: '/api/approvals', expected: [401, 200, 200, 200, 200, 403] },
    {
      method: 'POST',
      url: `/api/approvals/${fixture}/decision`,
      payload: { decision: 'rejected', hash: 'synthetic' },
      expected: [401, 404, 403, 403, 403, 403],
    },
    {
      method: 'POST',
      url: `/api/runs/${fixture}/interrupt`,
      expected: [401, 404, 403, 403, 403, 403],
    },
    {
      method: 'POST',
      url: `/api/runs/${fixture}/cancel`,
      expected: [401, 404, 403, 403, 404, 403],
    },
  ] as const;
  const identities = [
    {},
    { cookies: owner },
    { cookies: member },
    { headers: read },
    { headers: write },
    { headers: runner },
  ];
  for (const { expected, ...route } of routes) {
    const results = [];
    for (const identity of identities) {
      results.push((await app.inject({ ...route, ...identity })).statusCode);
    }
    expect(results, `${route.method} ${route.url}`).toEqual(expected);
  }
});

test('the workspace only includes authorized, active projects and omits card bodies', async () => {
  const cookies = await loginOwner(app);
  const member = memberCookies();
  const user = app.ctx.repos.users.findByEmail('member@example.org')!;
  for (const slug of ['public', 'private', 'closed']) {
    const { project, columns } = (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        cookies,
        payload: { name: slug, slug },
      })
    ).json();
    await app.inject({
      method: 'POST',
      url: '/api/projects/' + slug + '/cards',
      cookies,
      payload: { title: slug, column_id: columns[0].id, body: 'private text' },
    });
    if (slug !== 'private')
      app.ctx.repos.access.members.create({
        user_id: user.id,
        project_id: project.id,
        role: 'viewer',
      });
    if (slug === 'closed') app.ctx.repos.projects.update(project.id, { archived: true });
  }
  const url = '/api/workspace';
  expect((await app.inject({ url })).statusCode).toBe(401);
  const data = await app.inject({ url, cookies: member });
  expect(data.body).not.toContain('private');
  expect(data.json().cards).toEqual([expect.objectContaining({ title: 'public', blocked: false })]);
  expect((await app.inject({ url, cookies })).json().cards).toHaveLength(2);
});

test('board answers always carry permissions: full for the owner, role-based for members', async () => {
  const owner = await loginOwner(app);
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies: owner,
    payload: { name: 'Rights Demo', slug: 'rights-demo' },
  });
  expect(created.statusCode).toBe(201);
  const full = await app.inject({ url: '/api/projects/rights-demo/board', cookies: owner });
  expect(full.json().permissions).toEqual({ edit: true, manage: true, review: true, admin: true });

  const member = memberCookies();
  const user = app.ctx.repos.users.list().find((u) => u.email === 'member@example.org')!;
  app.ctx.repos.access.members.create({
    user_id: user.id,
    project_id: created.json().project.id as string,
    role: 'viewer',
  });
  const limited = await app.inject({ url: '/api/projects/rights-demo/board', cookies: member });
  expect(limited.json().permissions).toEqual({
    edit: false,
    manage: false,
    review: false,
    admin: false,
  });
});
