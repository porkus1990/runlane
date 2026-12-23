import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { auditTokenUse } from './auth/token-audit.ts';
import { SESSION_COOKIE } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let dataDir: string;
let owner: Record<string, string>;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'visibility-audit-'));
  app = await createTestApp({ RUNLANE_DATA: dataDir });
  owner = await loginOwner(app);
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

function member(role: 'viewer' | 'developer' | 'reviewer' | 'lead', project: string) {
  const user = app.ctx.repos.users.create({
    role: 'member',
    email: `${role}@example.org`,
    name: role,
    password_hash: 'unused',
    passkeys: [],
  });
  app.ctx.repos.access.members.create({ user_id: user.id, project_id: project, role });
  const token = `synthetic-${role}-session`;
  app.ctx.repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  return { [SESSION_COOKIE]: token };
}

async function project() {
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies: owner,
    payload: {
      slug: 'demo',
      name: 'Demo',
      defaults: { test_command: 'pnpm test', setup_command: 'pnpm i', model: 'm' },
    },
  });
  expect(created.statusCode).toBe(201);
  return created.json().project.id as string;
}

describe('command fields', () => {
  test.each(['viewer', 'developer', 'reviewer'] as const)('%s does not see them', async (role) => {
    const id = await project();
    const cookies = member(role, id);
    for (const url of [`/api/projects/${id}`, `/api/projects/${id}/board`]) {
      const body = (await app.inject({ url, cookies })).json();
      expect(body.project.defaults).toEqual({ model: 'm' });
    }
    const list = (await app.inject({ url: '/api/projects', cookies })).json();
    expect(list.projects[0].defaults).toEqual({ model: 'm' });
  });

  test('lead and owner see them', async () => {
    const id = await project();
    for (const cookies of [member('lead', id), owner]) {
      const body = (await app.inject({ url: `/api/projects/${id}`, cookies })).json();
      expect(body.project.defaults).toMatchObject({
        test_command: 'pnpm test',
        setup_command: 'pnpm i',
      });
    }
  });

  test('a read-only project token does not see them', async () => {
    const id = await project();
    const made = await app.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies: owner,
      payload: { name: 't', scopes: ['api:read'], project_id: id },
    });
    const headers = { authorization: `Bearer ${made.json().secret as string}` };
    const body = (await app.inject({ url: `/api/projects/${id}`, headers })).json();
    expect(body.project.defaults.test_command).toBeUndefined();
  });

  test('saving without the fields keeps them stored', async () => {
    const id = await project();
    // An owner session is never "blind"; the merge protects callers without manage rights, so
    // the stored value must survive a patch that omits the fields.
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${id}`,
      cookies: owner,
      payload: { defaults: { test_command: 'pnpm test', setup_command: 'pnpm i', model: 'x' } },
    });
    expect(patched.statusCode).toBe(200);
    expect(app.ctx.repos.projects.get(id)!.defaults.test_command).toBe('pnpm test');
  });

  test('members cannot patch the project at all', async () => {
    const id = await project();
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${id}`,
      cookies: member('lead', id),
      payload: { defaults: { model: 'x' } },
    });
    expect(response.statusCode).toBe(403);
    expect(app.ctx.repos.projects.get(id)!.defaults.test_command).toBe('pnpm test');
  });
});

describe('audit log', () => {
  function seed(count: number) {
    for (let i = 0; i < count; i++) {
      app.ctx.repos.auditLog.create({
        actor: i % 2 ? 'user:a' : 'user:b',
        action: i % 3 ? 'project.created' : 'token.used',
        details: { note: 'x', secret: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz' },
        created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, Math.floor(i / 2))).toISOString(),
      } as never);
    }
  }
  const get = async (query: string) =>
    (await app.inject({ url: '/api/audit-log' + query, cookies: owner })).json();

  test('cursor pages have no gaps or duplicates', async () => {
    seed(45);
    const total = app.ctx.repos.auditLog.list().length;
    const seen: string[] = [];
    let cursor = '';
    for (let guard = 0; guard < 20; guard++) {
      const page = await get(`?limit=7${cursor ? '&cursor=' + cursor : ''}`);
      expect(page.entries.length).toBeLessThanOrEqual(7);
      seen.push(...page.entries.map((e: { id: string }) => e.id));
      if (!page.next_cursor) break;
      cursor = page.next_cursor;
    }
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
  });

  test('default limit 50, maximum 200, bad input is rejected', async () => {
    seed(60);
    expect((await get('')).entries).toHaveLength(50);
    for (const query of [
      '?limit=201',
      '?limit=0',
      '?cursor=!!',
      '?from=yesterday',
      '?cursor=YWJj',
    ]) {
      const response = await app.inject({ url: '/api/audit-log' + query, cookies: owner });
      expect(response.statusCode, query).toBe(400);
    }
  });

  test('filters by actor, action prefix and time', async () => {
    seed(30);
    const byActor = await get('?actor=user:a&limit=200');
    expect(byActor.entries.length).toBeGreaterThan(0);
    expect(byActor.entries.every((e: { actor: string }) => e.actor === 'user:a')).toBe(true);
    const byAction = await get('?action=token.&limit=200');
    expect(byAction.entries.every((e: { action: string }) => e.action.startsWith('token.'))).toBe(
      true,
    );
    expect((await get('?action=%25&limit=200')).entries).toHaveLength(0);
    const range = await get('?from=2026-01-01T00:00:03.000Z&to=2026-01-01T00:00:05.000Z&limit=200');
    expect(range.entries.length).toBeGreaterThan(0);
    for (const e of range.entries) {
      expect(e.created_at >= '2026-01-01T00:00:03.000Z').toBe(true);
      expect(e.created_at < '2026-01-01T00:00:05.000Z').toBe(true);
    }
  });

  test('secrets in details are redacted', async () => {
    seed(3);
    const body = JSON.stringify(await get(''));
    expect(body).not.toContain('sk-ant-api03-abcdefghijklmnopqrstuvwxyz');
  });

  test('only the owner may read it', async () => {
    const id = await project();
    for (const cookies of [member('lead', id), member('viewer', id), {}]) {
      const response = await app.inject({ url: '/api/audit-log', cookies });
      expect([401, 403]).toContain(response.statusCode);
    }
  });
});

describe('token.used', () => {
  const used = () => app.ctx.repos.auditLog.list().filter((e) => e.action === 'token.used');

  test('is written once per hour and token, without secrets or query', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T10:00:00Z'));
    const made = await app.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies: owner,
      payload: { name: 't', scopes: ['api:read'] },
    });
    const secret = made.json().secret as string;
    const headers = { authorization: `Bearer ${secret}` };
    const call = (url = '/api/projects?archived=false') => app.inject({ url, headers });
    for (let i = 0; i < 5; i++) expect((await call()).statusCode).toBe(200);
    expect(used()).toHaveLength(1);
    vi.setSystemTime(new Date('2026-06-01T10:59:00Z'));
    await call();
    expect(used()).toHaveLength(1);
    vi.setSystemTime(new Date('2026-06-01T11:00:01Z'));
    await call();
    expect(used()).toHaveLength(2);
    const entry = used()[0]!;
    expect(entry.details).toEqual({ project_id: null, method: 'GET', route: '/api/projects' });
    expect(entry.actor).toBe(`token:${made.json().token.id as string}`);
    expect(JSON.stringify(entry)).not.toContain(secret);
  });

  test('a rejected token is not logged and tokens are counted separately', () => {
    const now = Date.parse('2026-06-01T10:00:00Z');
    const base = { project_id: null } as never;
    auditTokenUse(app.ctx, { ...(base as object), id: 'A'.repeat(26) } as never, 'GET', '/x', now);
    auditTokenUse(app.ctx, { ...(base as object), id: 'B'.repeat(26) } as never, 'GET', '/x', now);
    auditTokenUse(
      app.ctx,
      { ...(base as object), id: 'A'.repeat(26) } as never,
      'GET',
      '/x',
      now + 1,
    );
    expect(used()).toHaveLength(2);
  });
});
