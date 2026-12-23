/** Retention framework (HD-1): fake clock, synthetic data, no real services. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';
import type { AppContext } from '../context.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { createRetention, retentionMissing } from './service.ts';

const DAY = 86_400_000;
// Real "now": rows the app writes itself (login, audit) must not look expired.
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const logs: { object: Record<string, unknown>; message: string }[] = [];
const log = {
  error: (object: object, message: string) => logs.push({ object: object as never, message }),
};
const quick = { now: () => NOW, sleep: async () => {}, log };

async function setup(env: Record<string, string> = {}) {
  logs.length = 0;
  app = await createTestApp(env);
  await app.ready();
  const ctx: AppContext = app.ctx;
  const cookies = await loginOwner(app);
  await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies,
    payload: { slug: 'p', name: 'P' },
  });
  const project = ctx.repos.projects.list()[0]!;
  const columns = ctx.repos.columns.listByProject(project.id);
  const open = columns.find((c) => c.role !== 'done')!;
  const done = columns.find((c) => c.role === 'done')!;
  let n = 0;
  const card = (column = done, archived = false) =>
    ctx.repos.cards.create({
      project_id: project.id,
      column_id: column.id,
      number: ++n,
      title: 'K',
      archived,
    } as never);
  const run = (cardId: string, status: string, days: number, attempt = 1) =>
    ctx.repos.runs.create({
      card_id: cardId,
      attempt,
      status,
      executor: 'fake',
      prompt: '',
      finished_at: ago(days),
      created_at: ago(days),
      updated_at: ago(days),
    } as never);
  const event = (runId: string, seq: number, days: number) =>
    ctx.repos.runEvents.create({
      run_id: runId,
      seq,
      type: 'log',
      payload: {},
      created_at: ago(days),
    } as never);
  const count = (table: string) =>
    (ctx.db.$client.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  return { app, ctx, cookies, open, done, card, run, event, count };
}

describe('retention', () => {
  test('sync log (SY-2): finished runs after 30 days, resolved conflicts after 90, nothing else', async () => {
    const t = await setup();
    const c = t.card();
    const repos = t.ctx.repos;
    const source = repos.syncSources.create({ connector: 'fake', name: 'F' });
    const board = repos.syncBoards.create({
      source_id: source.id,
      external_board_id: 'b',
      name: 'B',
      last_seen_at: 't',
    });
    const link = repos.syncLinks.create({
      source_id: source.id,
      board_id: board.id,
      project_id: c.project_id,
      mapping: {
        status_field: null,
        statuses: [],
        fields: [],
        writable: [],
        protected: [],
        allow_trigger_columns: false,
      },
    });
    const item = repos.syncItems.create({
      link_id: link.id,
      external_id: 'e',
      card_id: c.id,
      last_synced_at: 't',
    });
    const run = (days: number, finish: boolean) => {
      const r = repos.syncRuns.start(
        { source_id: source.id, link_id: link.id, kind: 'pull' },
        ago(days),
      );
      if (finish) repos.syncRuns.finish(r.id, { status: 'succeeded', counts: {} }, ago(days));
      return r;
    };
    run(31, true); // expired
    run(29, true); // young
    const stuck = run(400, false); // still running: never deleted
    const conflict = (field: string, resolvedDays: number | null) => {
      const x = repos.syncConflicts.open({
        link_id: link.id,
        item_id: item.id,
        field,
        local_hash: 'a',
        external_hash: 'b',
      });
      if (resolvedDays !== null) repos.syncConflicts.resolve(x.row.id, 'local', ago(resolvedDays));
      return x.row;
    };
    conflict('a', 91); // expired
    conflict('b', 89); // young
    const open = conflict('c', null); // open for ever: stays
    const retention = createRetention(t.ctx, quick);
    expect(retention.preview()).toMatchObject({ sync_runs: 1, sync_conflicts: 1 });
    const deleted = await retention.run();
    expect(deleted).toMatchObject({ sync_runs: 1, sync_conflicts: 1 });
    expect(t.count('sync_runs')).toBe(2);
    expect(repos.syncRuns.get(stuck.id)).toBeDefined();
    expect(t.count('sync_conflicts')).toBe(2);
    expect(repos.syncConflicts.get(open.id)).toBeDefined();
    expect(t.count('sync_items')).toBe(1);
    expect(t.count('sync_links')).toBe(1);
  });

  test('sync log: period 0 keeps everything', async () => {
    const t = await setup({ RUNLANE_RETENTION_SYNC_RUNS_DAYS: '0' });
    const source = t.ctx.repos.syncSources.create({ connector: 'fake', name: 'F' });
    const r = t.ctx.repos.syncRuns.start({ source_id: source.id, kind: 'discover' }, ago(900));
    t.ctx.repos.syncRuns.finish(r.id, { status: 'succeeded', counts: {} }, ago(900));
    const retention = createRetention(t.ctx, quick);
    expect(retention.preview().sync_runs).toBe(0);
    expect((await retention.run()).sync_runs).toBe(0);
    expect(t.count('sync_runs')).toBe(1);
  });

  test('default (all off) deletes nothing but expired sessions', async () => {
    const t = await setup();
    const c = t.card();
    const r = t.run(c.id, 'succeeded', 900);
    t.event(r.id, 0, 900);
    t.ctx.repos.cardEvents.create({
      card_id: c.id,
      type: 'x',
      actor: 'a',
      created_at: ago(900),
    } as never);
    t.ctx.repos.auditLog.create({ action: 'a', actor: 'b', created_at: ago(900) } as never);
    const user = t.ctx.repos.users.list()[0]!;
    t.ctx.repos.sessions.create({ user_id: user.id, token_hash: 'old', expires_at: ago(1) });
    const deleted = await createRetention(t.ctx, quick).run();
    expect(deleted.sessions).toBe(1);
    expect(t.count('runs')).toBe(1);
    expect(t.count('run_events')).toBe(1);
    expect(t.count('card_events')).toBeGreaterThan(0);
    expect(t.count('audit_log')).toBeGreaterThan(0);
  });

  test('run_events: deleted after the period, only of finished runs', async () => {
    const t = await setup({ RUNLANE_RETENTION_RUN_EVENTS_DAYS: '30' });
    const c = t.card(t.open);
    const finished = t.run(c.id, 'succeeded', 100);
    const live = t.run(c.id, 'running', 100, 2);
    t.event(finished.id, 0, 100);
    t.event(finished.id, 1, 5);
    t.event(live.id, 0, 100);
    const deleted = await createRetention(t.ctx, quick).run();
    expect(deleted.run_events).toBe(1);
    expect(t.count('run_events')).toBe(2);
    expect(t.count('runs')).toBe(2);
  });

  test('card_events and audit_log are pruned after their period', async () => {
    const t = await setup({
      RUNLANE_RETENTION_CARD_EVENTS_DAYS: '10',
      RUNLANE_AUDIT_RETENTION_DAYS: '20',
    });
    const c = t.card();
    t.ctx.repos.cardEvents.create({
      card_id: c.id,
      type: 'x',
      actor: 'a',
      created_at: ago(11),
    } as never);
    t.ctx.repos.cardEvents.create({
      card_id: c.id,
      type: 'x',
      actor: 'a',
      created_at: ago(9),
    } as never);
    t.ctx.repos.auditLog.create({ action: 'old', actor: 'b', created_at: ago(21) } as never);
    t.ctx.repos.auditLog.create({ action: 'new', actor: 'b', created_at: ago(19) } as never);
    const before = t.count('audit_log');
    const deleted = await createRetention(t.ctx, quick).run();
    expect(deleted.card_events).toBe(1);
    expect(deleted.audit_log).toBe(1);
    // plus the summary entry, which carries numbers only
    expect(t.count('audit_log')).toBe(before - 1 + 1);
    const summary = t.ctx.repos.auditLog.listRecent(1)[0]!;
    expect(summary.action).toBe('retention.pruned');
    expect(summary.details).toMatchObject({ card_events: 1, audit_log: 1 });
  });

  test('runs: only finished runs of closed cards go; events cascade', async () => {
    const t = await setup({ RUNLANE_RETENTION_RUNS_DAYS: '30' });
    const closed = t.card(t.done);
    const archived = t.card(t.open, true);
    const openCard = t.card(t.open);
    const gone = t.run(closed.id, 'failed', 60);
    const gone2 = t.run(archived.id, 'succeeded', 60);
    const keepOpen = t.run(openCard.id, 'succeeded', 60);
    const keepRecent = t.run(closed.id, 'succeeded', 5, 2);
    const keepLive = t.run(closed.id, 'running', 60, 3);
    for (const r of [gone, gone2, keepOpen, keepRecent, keepLive]) t.event(r.id, 0, 1);
    const deleted = await createRetention(t.ctx, quick).run();
    expect(deleted.runs).toBe(2);
    expect(deleted.run_events).toBe(2);
    const left = t.ctx.repos.runs
      .list()
      .map((r) => r.id)
      .sort();
    expect(left).toEqual([keepOpen.id, keepRecent.id, keepLive.id].sort());
    expect(t.count('run_events')).toBe(3);
  });

  test('batches are bounded and the time limit stops a pass', async () => {
    const t = await setup({ RUNLANE_RETENTION_CARD_EVENTS_DAYS: '10' });
    const c = t.card();
    for (let i = 0; i < 25; i++)
      t.ctx.repos.cardEvents.create({
        card_id: c.id,
        type: 'x',
        actor: 'a',
        created_at: ago(50),
      } as never);
    let clock = NOW;
    let pauses = 0;
    const service = createRetention(t.ctx, {
      now: () => clock,
      sleep: async () => {
        pauses++;
        clock += 1000;
      },
      batchSize: 10,
      maxMs: 500,
      log,
    });
    // cutoff uses the clock, so rows stay expired as it advances
    const first = await service.run();
    expect(first.card_events).toBe(20); // 10, pause, 10, deadline reached after the next pause
    expect(pauses).toBe(1);
    clock = NOW;
    const second = await service.run();
    expect(second.card_events).toBe(5);
  });

  test('preview counts without deleting and needs the owner', async () => {
    const t = await setup({ RUNLANE_RETENTION_CARD_EVENTS_DAYS: '1' });
    const c = t.card();
    t.ctx.repos.cardEvents.create({
      card_id: c.id,
      type: 'x',
      actor: 'a',
      created_at: new Date(Date.now() - 5 * DAY).toISOString(),
    } as never);
    const before = t.count('card_events');
    const denied = await t.app.inject({ method: 'POST', url: '/api/retention/preview' });
    expect(denied.statusCode).toBe(401);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/retention/preview',
      cookies: t.cookies,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().counts.card_events).toBe(1);
    expect(t.count('card_events')).toBe(before);
  });

  test('audit export before delete: file written (0600) or nothing is deleted', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'rl-ret-')), 'export');
    const t = await setup({
      RUNLANE_AUDIT_RETENTION_DAYS: '5',
      RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR: dir,
    });
    t.ctx.repos.auditLog.create({
      action: 'old',
      actor: 'b',
      details: { k: 1 },
      created_at: ago(30),
    } as never);
    const service = createRetention(t.ctx, quick);
    const deleted = await service.run();
    expect(deleted.audit_log).toBeGreaterThan(0);
    const [file] = readdirSync(dir);
    expect(statSync(join(dir, file!)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, file!), 'utf8')).toContain('"action":"old"');

    // A failing export (the directory is a file) keeps the rows and logs the error object.
    const blocked = join(mkdtempSync(join(tmpdir(), 'rl-ret-')), 'file');
    writeFileSync(blocked, 'x');
    const t2 = await setup({
      RUNLANE_AUDIT_RETENTION_DAYS: '5',
      RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR: blocked,
    });
    t2.ctx.repos.auditLog.create({ action: 'old', actor: 'b', created_at: ago(30) } as never);
    const n = t2.count('audit_log');
    const result = await createRetention(t2.ctx, quick).run();
    expect(result.audit_log).toBe(0);
    expect(t2.count('audit_log')).toBe(n);
    expect(logs[0]!.object.err).toBeInstanceOf(Error);
  });

  test('an error is logged and the next pass works', async () => {
    const t = await setup({ RUNLANE_RETENTION_CARD_EVENTS_DAYS: '10' });
    const c = t.card();
    t.ctx.repos.cardEvents.create({
      card_id: c.id,
      type: 'x',
      actor: 'a',
      created_at: ago(50),
    } as never);
    const real = t.ctx.repos.retention.deleteBatch;
    let fail = true;
    t.ctx.repos.retention.deleteBatch = ((...args: Parameters<typeof real>) => {
      if (fail && args[0] === 'card_events') throw new Error('disk');
      return real(...args);
    }) as typeof real;
    const service = createRetention(t.ctx, quick);
    await service.run();
    expect(logs).toHaveLength(1);
    expect(logs[0]!.object.err).toBeInstanceOf(Error);
    fail = false;
    const again = await service.run();
    expect(again.card_events).toBe(1);
    expect(service.stats().deletedTotal.card_events).toBe(1);
    expect(service.stats().lastRunSeconds).toBe(Math.floor(NOW / 1000));
  });

  test('orphan attachments are only reported unless enabled', async () => {
    const t = await setup();
    const dir = join(t.ctx.config.dataDir, 'attachments');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'stray.bin');
    writeFileSync(file, 'x');
    const old = new Date(NOW - 3 * DAY);
    utimesSync(file, old, old);
    const c = t.card();
    t.ctx.repos.attachments.create({
      card_id: c.id,
      filename: 'a',
      mime_type: 'x/y',
      size: 1,
      sha256: 'x',
      path: 'missing.bin',
    } as never);
    try {
      const service = createRetention(t.ctx, quick);
      expect(service.preview()).toMatchObject({ attachment_files: 1, attachment_rows: 1 });
      await service.run();
      expect(existsSync(file)).toBe(true);
      expect(t.count('attachments')).toBe(1);
    } finally {
      // the data directory is shared, so the test file is removed again
      (await import('node:fs')).rmSync(dir, { recursive: true, force: true });
    }
  });

  test('orphan attachments are removed with RUNLANE_RETENTION_ORPHAN_ATTACHMENTS=1', async () => {
    const t = await setup({ RUNLANE_RETENTION_ORPHAN_ATTACHMENTS: '1' });
    const dir = join(t.ctx.config.dataDir, 'attachments');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'stray.bin');
    writeFileSync(file, 'x');
    const old = new Date(NOW - 3 * DAY);
    utimesSync(file, old, old);
    const c = t.card();
    t.ctx.repos.attachments.create({
      card_id: c.id,
      filename: 'a',
      mime_type: 'x/y',
      size: 1,
      sha256: 'x',
      path: 'missing.bin',
    } as never);
    try {
      const deleted = await createRetention(t.ctx, quick).run();
      expect(deleted).toMatchObject({ attachment_files: 1, attachment_rows: 1 });
      expect(existsSync(file)).toBe(false);
      expect(t.count('attachments')).toBe(0);
    } finally {
      (await import('node:fs')).rmSync(dir, { recursive: true, force: true });
    }
  });

  test('metrics expose last run and deleted totals with fixed labels', async () => {
    const token = 'm'.repeat(40);
    const t = await setup({ RUNLANE_METRICS_TOKEN: token });
    const res = await t.app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: 'Bearer ' + token },
    });
    expect(res.body).toContain('runlane_retention_last_run_timestamp_seconds');
    expect(res.body).toContain('runlane_retention_deleted_total{table="run_events"}');
  });

  test('diagnostics warn only without any period and with a large table', async () => {
    const t = await setup();
    expect(retentionMissing(t.ctx)).toBe(false);
    t.ctx.repos.retention.countRows = () => 1_000_001;
    expect(retentionMissing(t.ctx)).toBe(true);
    const configured = await setup({ RUNLANE_RETENTION_RUNS_DAYS: '30' });
    configured.ctx.repos.retention.countRows = () => 5_000_000;
    expect(retentionMissing(configured.ctx)).toBe(false);
  });
});
