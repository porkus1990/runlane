/** HD-4: upgrade from Alpha 1 leaves members without project access; diagnostics and a tool fix it. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@runlane/db';
import { createOldDatabase } from '@runlane/db/upgrade-fixture';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { hashPassword } from './auth/password.ts';
import { SESSION_COOKIE } from './auth/session.ts';
import { createTestApp, loginOwner, OWNER, withBrowserOrigin } from './testing/app.ts';
import { exportDiagnostics } from './diagnostics/report.ts';

const PASSWORD = 'test-password-for-test';

async function diagnostics(app: FastifyInstance, cookies: Record<string, string>) {
  const response = await app.inject({ url: '/api/diagnostics', cookies });
  expect(response.statusCode).toBe(200);
  return response.json() as { notices: string[]; membersWithoutAccess?: number };
}
async function migrateAccess(
  app: FastifyInstance,
  cookies: Record<string, string>,
  payload: Record<string, unknown>,
) {
  return app.inject({ method: 'POST', url: '/api/team/migrate-access', cookies, payload });
}

describe('upgrade from the Alpha 1 schema (0000_init)', () => {
  let dir: string;
  let app: FastifyInstance;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'rl-access-'));
    const file = join(dir, 'data.db');
    const hash = await hashPassword(PASSWORD);
    const ownerHash = await hashPassword(OWNER.password);
    createOldDatabase(file, 0, (client) => {
      const user = client.prepare(
        "INSERT INTO users (id, created_at, updated_at, email, name, password_hash, role, passkeys) VALUES (?,'t','t',?,?,?, ?,'[]')",
      );
      user.run('o1', OWNER.email, 'Owner', ownerHash, 'owner');
      user.run('m1', 'one@example.org', 'One', hash, 'member');
      user.run('m2', 'two@example.org', 'Two', hash, 'member');
      client
        .prepare(
          "INSERT INTO projects (id, created_at, updated_at, slug, name, sort) VALUES ('p1','t','t','demo','Demo','a')",
        )
        .run();
    });
    const db = openDatabase(file);
    const config = loadConfig({
      RUNLANE_LOG_LEVEL: 'silent',
      RUNLANE_OWNER_EMAIL: OWNER.email,
      RUNLANE_OWNER_PASSWORD: OWNER.password,
      RUNLANE_WEB_DIST: 'does-not-exist',
      RUNLANE_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
    });
    app = await buildApp({ config, db });
    app.addHook('onClose', async () => db.$client.close());
    withBrowserOrigin(app, config.publicUrl);
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('diagnostics count two members, the tool fixes them, members then see the project', async () => {
    const owner = await loginOwner(app);
    const before = await diagnostics(app, owner);
    expect(before.membersWithoutAccess).toBe(2);
    expect(before.notices).toContain('members_without_access');
    // The export carries only the notice code, never a count or a name.
    const exported = exportDiagnostics(
      (await app.inject({ url: '/api/diagnostics', cookies: owner })).json(),
    );
    expect(JSON.stringify(exported)).not.toMatch(/example\.org|One|Two/);

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'one@example.org', password: PASSWORD },
    });
    const member = { [SESSION_COOKIE]: login.cookies[0]!.value };
    expect((await app.inject({ url: '/api/projects', cookies: member })).json().projects).toEqual(
      [],
    );

    const preview = await migrateAccess(app, owner, {
      project_id: 'p1',
      role: 'viewer',
      dry_run: true,
    });
    expect(preview.json()).toMatchObject({ dry_run: true, assigned: 2, skipped: 0 });
    expect((await diagnostics(app, owner)).membersWithoutAccess).toBe(2);

    const applied = await migrateAccess(app, owner, { project_id: 'p1', role: 'viewer' });
    expect(applied.json()).toMatchObject({ assigned: 2, remaining: 0 });
    const after = await diagnostics(app, owner);
    expect(after.membersWithoutAccess).toBe(0);
    expect(after.notices).not.toContain('members_without_access');
    const projects = (await app.inject({ url: '/api/projects', cookies: member })).json().projects;
    expect(projects.map((p: { id: string }) => p.id)).toEqual(['p1']);

    const audit = app.ctx.repos.auditLog.list().find((e) => e.action === 'team.access_migrated');
    expect(audit?.details).toEqual({ role: 'viewer', count: 2, user_ids: ['m1', 'm2'] });
    expect(JSON.stringify(audit)).not.toContain('example.org');
  });
});

describe('migrate-access', () => {
  let app: FastifyInstance;
  let owner: Record<string, string>;
  let project: string;
  async function add(email: string) {
    const created = await app.inject({
      method: 'POST',
      url: '/api/team',
      cookies: owner,
      payload: { name: email, email, password: PASSWORD },
    });
    return created.json().id as string;
  }
  beforeEach(async () => {
    app = await createTestApp();
    owner = await loginOwner(app);
    const p = await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies: owner,
      payload: { slug: 'alpha', name: 'alpha' },
    });
    project = p.json().project.id;
  });
  afterEach(() => app.close());

  test('owners, disabled and already assigned members are not counted', async () => {
    const free = await add('free@example.org');
    const disabled = await add('off@example.org');
    const assigned = await add('has@example.org');
    await app.inject({
      method: 'PATCH',
      url: '/api/team/' + disabled,
      cookies: owner,
      payload: { disabled: true },
    });
    await app.inject({
      method: 'PUT',
      url: `/api/team/${assigned}/projects/${project}`,
      cookies: owner,
      payload: { role: 'lead' },
    });
    expect((await diagnostics(app, owner)).membersWithoutAccess).toBe(1);
    const team = (await app.inject({ url: '/api/team', cookies: owner })).json();
    expect(team.without_access).toEqual([free]);
    const removed = await add('gone@example.org');
    await app.inject({
      method: 'DELETE',
      url: '/api/team/' + removed,
      cookies: owner,
      payload: { mode: 'remove' },
    });
    expect((await diagnostics(app, owner)).membersWithoutAccess).toBe(1);
  });

  test('is idempotent and keeps an existing role', async () => {
    const free = await add('free@example.org');
    const assigned = await add('has@example.org');
    await app.inject({
      method: 'PUT',
      url: `/api/team/${assigned}/projects/${project}`,
      cookies: owner,
      payload: { role: 'lead' },
    });
    const first = await migrateAccess(app, owner, {
      project_id: project,
      role: 'viewer',
      user_ids: [free, assigned],
    });
    expect(first.json()).toMatchObject({ assigned: 1, skipped: 1, remaining: 0 });
    const second = await migrateAccess(app, owner, {
      project_id: project,
      role: 'viewer',
      user_ids: [free, assigned],
    });
    expect(second.json()).toMatchObject({ assigned: 0, skipped: 2 });
    expect(app.ctx.repos.access.membership(assigned, project)?.role).toBe('lead');
    expect(app.ctx.repos.access.membership(free, project)?.role).toBe('viewer');
    expect(
      app.ctx.repos.auditLog.list().filter((e) => e.action === 'team.access_migrated'),
    ).toHaveLength(1);
  });

  test('rejects bad input and non-owners', async () => {
    const member = await add('m@example.org');
    expect(
      (await migrateAccess(app, owner, { project_id: 'missing', role: 'viewer' })).statusCode,
    ).toBe(404);
    expect(
      (await migrateAccess(app, owner, { project_id: project, role: 'owner' })).statusCode,
    ).toBe(400);
    expect(
      (await migrateAccess(app, owner, { project_id: project, role: 'viewer', user_ids: ['nope'] }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await migrateAccess(app, owner, {
          project_id: project,
          role: 'viewer',
          user_ids: [member],
          extra: 1,
        })
      ).statusCode,
    ).toBe(400);
    app.ctx.repos.users.update(member, { must_change_password: false });
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'm@example.org', password: PASSWORD },
    });
    const cookies = { [SESSION_COOKIE]: login.cookies[0]!.value };
    expect(
      (await migrateAccess(app, cookies, { project_id: project, role: 'viewer' })).statusCode,
    ).toBe(403);
    expect((await migrateAccess(app, {}, { project_id: project, role: 'viewer' })).statusCode).toBe(
      401,
    );
  });
});
