import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { SESSION_COOKIE } from './auth/session.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let owner: Record<string, string>;
let dataDir: string;
const account = { email: 'erika.muster@example.org', password: 'test-password-for-test' };

const call = (
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
  c = owner,
) => app.inject({ method, url, cookies: c, ...(payload ? { payload } : {}) });

async function setup(slug: string) {
  const p = (await call('POST', '/api/projects', { slug, name: slug })).json();
  const c = (
    await call('POST', `/api/projects/${slug}/cards`, { title: slug, column_id: p.columns[0].id })
  ).json();
  return { project: p.project.id as string, card: c.card.id as string };
}

/** Every text value of every table that contains the needle (audit log excluded when asked). */
function find(needle: string, skip: string[] = []) {
  const db = app.ctx.db.$client;
  const hits: string[] = [];
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%'",
    )
    .all() as { name: string }[];
  for (const { name } of tables) {
    if (skip.includes(name)) continue;
    const cols = (db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]).map(
      (c) => c.name,
    );
    for (const col of cols) {
      const row = db
        .prepare(`SELECT count(*) AS n FROM "${name}" WHERE CAST("${col}" AS TEXT) LIKE ?`)
        .get(`%${needle}%`) as { n: number };
      if (row.n > 0) hits.push(`${name}.${col}`);
    }
  }
  return hits;
}

let member: string;
let alpha: { project: string; card: string };

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'rl-privacy-'));
  app = await createTestApp({ RUNLANE_DATA: dataDir });
  owner = await loginOwner(app);
  member = (await call('POST', '/api/team', { ...account, name: 'Erika Muster' })).json().id;
  alpha = await setup('alpha');
  await call('PUT', `/api/team/${member}/projects/${alpha.project}`, { role: 'lead' });
  app.ctx.repos.users.update(member, { must_change_password: false });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: account });
  const cookies = { [SESSION_COOKIE]: login.cookies[0]!.value };
  await call('POST', `/api/cards/${alpha.card}/comments`, { body: 'Hallo' }, cookies);
  app.ctx.repos.cards.update(alpha.card, { assignee: `user:${member}` });
  // A raw email in an audit detail, as a failed login would leave it.
  app.ctx.repos.auditLog.create({
    actor: 'system',
    action: 'auth.failed',
    details: { email: account.email.toUpperCase() },
  });
});
afterEach(() => app.close());

test('removal erases the person everywhere and keeps the history', async () => {
  expect(find(account.email, []).length).toBeGreaterThan(0);
  const res = await call('DELETE', `/api/team/${member}`, {});
  expect(res.statusCode).toBe(204);
  for (const needle of [account.email, 'Erika', member]) {
    const hits = find(needle).filter((h) => h !== 'audit_log.target' && h !== 'audit_log.id');
    expect(hits, needle).toEqual([]);
  }
  // Only the removal entry still names the id, and it holds no personal data.
  const audit = app.ctx.repos.auditLog.listRecent(50);
  const removed = audit.find((e) => e.action === 'team.removed')!;
  expect(removed.target).toBe(member);
  expect(JSON.stringify(removed)).not.toMatch(/erika/i);
  expect(app.ctx.repos.cardComments.listByCard(alpha.card)[0]!.author).toBe('user:deleted');
  expect(app.ctx.repos.cards.get(alpha.card)!.assignee).toBe('user:deleted');
  expect(app.ctx.repos.users.get(member)).toBeUndefined();
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: account });
  expect(login.statusCode).toBe(401);
});

test('anonymising keeps the account row as a placeholder and blocks login', async () => {
  await call('DELETE', `/api/team/${member}`, { mode: 'anonymize' });
  const user = app.ctx.repos.users.get(member)!;
  expect(user.name).toBe('Gelöschter Nutzer');
  expect(user.deleted_at).not.toBeNull();
  expect(find(account.email)).toEqual([]);
  expect(find('Erika')).toEqual([]);
  expect(app.ctx.repos.access.projects(member)).toEqual([]);
  expect(app.ctx.repos.cardComments.listByCard(alpha.card)[0]!.author).toBe(`user:${member}`);
  expect(
    (await call('GET', '/api/team')).json().members.some((m: { id: string }) => m.id === member),
  ).toBe(false);
  expect(
    (await app.inject({ method: 'POST', url: '/api/auth/login', payload: account })).statusCode,
  ).toBe(401);
  expect((await call('DELETE', `/api/team/${member}`, {})).statusCode).toBe(404);
});

test('the last owner cannot be removed', async () => {
  const owners = app.ctx.repos.users.list().filter((u) => u.role === 'owner');
  const res = await call('DELETE', `/api/team/${owners[0]!.id}`, {});
  expect(res.statusCode).toBe(409);
  expect(res.json().error.code).toBe('auth.last_owner');
  expect(app.ctx.repos.users.get(owners[0]!.id)).toBeDefined();
});

test('export is complete, owner only and audited', async () => {
  const res = await call('GET', `/api/team/${member}/export`);
  expect(res.statusCode).toBe(200);
  const data = res.json();
  expect(data.account).toMatchObject({ email: account.email, name: 'Erika Muster' });
  expect(data.memberships).toHaveLength(1);
  expect(data.sessions).toHaveLength(1);
  expect(data.comments[0].body).toBe('Hallo');
  expect(data.assigned_cards[0].id).toBe(alpha.card);
  expect(data.audit_entries.length).toBeGreaterThan(0);
  const text = res.body;
  expect(text).not.toMatch(/password_hash|token_hash|argon2/);
  expect(app.ctx.repos.auditLog.listRecent(5).some((e) => e.action === 'team.exported')).toBe(true);
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: account });
  const cookies = { [SESSION_COOKIE]: login.cookies[0]!.value };
  expect((await call('GET', `/api/team/${member}/export`, undefined, cookies)).statusCode).toBe(
    403,
  );
  expect((await call('DELETE', `/api/team/${member}`, {}, cookies)).statusCode).toBe(403);
  expect((await call('GET', '/api/team/nope/export')).statusCode).toBe(404);
});

test('project erasure leaves no row with the project id and no files', async () => {
  const { project, card } = alpha;
  const keep = await setup('bravo');
  const repo = app.ctx.repos.projectRepos.create({
    project_id: project,
    provider: 'github',
    owner: 'o',
    name: 'r',
  } as never);
  void repo;
  const run = app.ctx.repos.runs.create({
    card_id: card,
    attempt: 1,
    executor: 'fake',
    prompt: 'p',
    status: 'succeeded',
    workdir: join(dataDir, 'worktrees', 'ALPHA-1-1'),
  } as never);
  app.ctx.repos.runEvents.create({ run_id: run.id, seq: 1, type: 'log', payload: {} } as never);
  const token = app.ctx.repos.apiTokens.create({
    project_id: project,
    name: 't',
    hash: 'h'.repeat(10),
    scopes: ['api:read'],
  } as never);
  for (const dir of [
    'worktrees/ALPHA-1-1',
    'repos/github/o/r.git',
    `runs/${run.id}`,
    'attachments',
  ]) {
    mkdirSync(join(dataDir, dir), { recursive: true });
  }
  writeFileSync(join(dataDir, 'worktrees/ALPHA-1-1/f'), 'x');
  const file = join(dataDir, 'attachments', 'a.txt');
  writeFileSync(file, 'x');
  app.ctx.repos.attachments.create({
    card_id: card,
    filename: 'a.txt',
    mime_type: 'text/plain',
    size: 1,
    sha256: 'x',
    path: file,
  } as never);
  app.ctx.repos.settings.setValue(`issue_sync.${card}`, { a: 1 });
  // Sync state of the project (SY-2), plus a second project's link that must stay.
  const source = app.ctx.repos.syncSources.create({ connector: 'fake', name: 'Fake' });
  const syncBoard = app.ctx.repos.syncBoards.create({
    source_id: source.id,
    external_board_id: 'b1',
    name: 'B',
    last_seen_at: 't',
  });
  const mapping = {
    status_field: null,
    statuses: [],
    fields: [],
    writable: [],
    protected: [],
    allow_trigger_columns: false,
  };
  const link = app.ctx.repos.syncLinks.create({
    source_id: source.id,
    board_id: syncBoard.id,
    project_id: project,
    mapping,
  });
  const item = app.ctx.repos.syncItems.create({
    link_id: link.id,
    external_id: 'e1',
    card_id: card,
    last_synced_at: 't',
  });
  app.ctx.repos.syncConflicts.open({
    link_id: link.id,
    item_id: item.id,
    field: 'title',
    local_hash: 'a',
    external_hash: 'b',
  });
  const syncRun = app.ctx.repos.syncRuns.start(
    { source_id: source.id, link_id: link.id, kind: 'pull' },
    't',
  );
  const keepLink = app.ctx.repos.syncLinks.create({
    source_id: source.id,
    board_id: syncBoard.id,
    project_id: keep.project,
    mapping,
  });

  expect((await call('DELETE', `/api/projects/alpha`, {})).statusCode).toBe(400);
  expect((await call('DELETE', `/api/projects/alpha`, { confirm: 'bravo' })).statusCode).toBe(400);
  const bound = { authorization: 'Bearer nope' };
  expect(
    (
      await app.inject({
        method: 'DELETE',
        url: '/api/projects/alpha',
        headers: bound,
        payload: { confirm: 'alpha' },
      })
    ).statusCode,
  ).toBe(401);

  expect((await call('DELETE', `/api/projects/alpha`, { confirm: 'alpha' })).statusCode).toBe(204);
  expect(find(project, ['audit_log'])).toEqual([]);
  expect(find(card, ['audit_log'])).toEqual([]);
  expect(find(run.id, ['audit_log'])).toEqual([]);
  expect(find(token.id, ['audit_log'])).toEqual([]);
  for (const id of [link.id, item.id, syncRun.id]) expect(find(id, ['audit_log'])).toEqual([]);
  expect(app.ctx.repos.syncLinks.get(keepLink.id)).toBeDefined();
  for (const path of [
    'worktrees/ALPHA-1-1',
    'repos/github/o/r.git',
    `runs/${run.id}`,
    'attachments/a.txt',
  ]) {
    expect(existsSync(join(dataDir, path)), path).toBe(false);
  }
  // Other projects stay untouched.
  expect(app.ctx.repos.cards.get(keep.card)).toBeDefined();
  const entry = app.ctx.repos.auditLog.listRecent(10).find((e) => e.action === 'project.deleted')!;
  expect(entry.details).toMatchObject({
    cards: 1,
    runs: 1,
    run_events: 1,
    api_tokens: 1,
    project_repos: 1,
    sync_links: 1,
    sync_items: 1,
    sync_conflicts: 1,
    sync_runs: 1,
  });
  expect(JSON.stringify(entry)).not.toContain('alpha');
});

test('the member list reports a pending forced password change', async () => {
  const flag = async () =>
    (
      (await call('GET', '/api/team')).json().members as {
        id: string;
        must_change_password: boolean;
      }[]
    ).find((m) => m.id === member)?.must_change_password;
  expect(await flag()).toBe(false);
  app.ctx.repos.users.update(member, { must_change_password: true });
  expect(await flag()).toBe(true);
});
