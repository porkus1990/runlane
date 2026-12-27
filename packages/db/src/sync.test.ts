/** Sync tables and repositories (SY-2): constraints, cascades, upsert, retention helpers. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { syncMappingSchema } from '@runlane/shared';
import { openDatabase, type DatabaseHandle } from './database.ts';
import { createRepositories, type Repositories } from './repositories/index.ts';
import { createOldDatabase } from './upgrade-fixture.ts';

let db: DatabaseHandle;
let repos: Repositories;
beforeEach(() => {
  db = openDatabase(':memory:');
  repos = createRepositories(db);
});
afterEach(() => db.$client.close());

const count = (table: string) =>
  (db.$client.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const mapping = syncMappingSchema.parse({});

function world(slug = 'p') {
  const project = repos.projects.create({ slug, name: slug, sort: 'a0' });
  const column = repos.columns.create({
    project_id: project.id,
    name: 'S',
    role: 'todo',
    sort: 'a0',
  });
  const card = repos.cards.create({ project_id: project.id, column_id: column.id, title: 't' });
  const source = repos.syncSources.create({ connector: 'fake', name: 'Fake' });
  const board = repos.syncBoards.create({
    source_id: source.id,
    external_board_id: 'b1',
    name: 'B1',
    last_seen_at: '2026-01-01T00:00:00.000Z',
  });
  const link = repos.syncLinks.create({
    source_id: source.id,
    board_id: board.id,
    project_id: project.id,
    mapping,
  });
  const item = repos.syncItems.create({
    link_id: link.id,
    external_id: 'e1',
    card_id: card.id,
    last_synced_at: '2026-01-01T00:00:00.000Z',
  });
  return { project, column, card, source, board, link, item };
}

describe('sync schema', () => {
  test('defaults and the mapping JSON round-trip', () => {
    const w = world();
    expect(w.source).toMatchObject({ new_boards: 'propose', status: 'active', config: {} });
    expect(w.board.state).toBe('proposed');
    expect(w.link).toMatchObject({
      direction: 'import',
      conflict_rule: 'runlane_leads',
      cursor: null,
    });
    expect(syncMappingSchema.parse(repos.syncLinks.get(w.link.id)!.mapping)).toEqual(mapping);
    expect(w.item.base_hashes).toEqual({});
  });

  test('uniqueness: board per source, link per board and project, item per link', () => {
    const w = world();
    const dup = (fn: () => unknown) => expect(fn).toThrow(/UNIQUE/);
    dup(() =>
      repos.syncBoards.create({
        source_id: w.source.id,
        external_board_id: 'b1',
        name: 'x',
        last_seen_at: 't',
      }),
    );
    dup(() =>
      repos.syncLinks.create({
        source_id: w.source.id,
        board_id: w.board.id,
        project_id: w.project.id,
        mapping,
      }),
    );
    dup(() =>
      repos.syncItems.create({ link_id: w.link.id, external_id: 'e1', last_synced_at: 't' }),
    );
    // Same card twice in one link is refused, too.
    dup(() =>
      repos.syncItems.create({
        link_id: w.link.id,
        external_id: 'e2',
        card_id: w.card.id,
        last_synced_at: 't',
      }),
    );
    // Same external ID in a second board of the same project does not collide.
    const board2 = repos.syncBoards.create({
      source_id: w.source.id,
      external_board_id: 'b2',
      name: 'B2',
      last_seen_at: 't',
    });
    const link2 = repos.syncLinks.create({
      source_id: w.source.id,
      board_id: board2.id,
      project_id: w.project.id,
      mapping,
    });
    expect(
      repos.syncItems.create({ link_id: link2.id, external_id: 'e1', last_synced_at: 't' }).id,
    ).toBeTruthy();
    expect(repos.syncLinks.listByProject(w.project.id)).toHaveLength(2);
  });

  test('at most one open conflict per item and field', () => {
    const w = world();
    const first = repos.syncConflicts.open({
      link_id: w.link.id,
      item_id: w.item.id,
      field: 'title',
      local_hash: 'a',
      external_hash: 'b',
    });
    expect(first.created).toBe(true);
    const again = repos.syncConflicts.open({
      link_id: w.link.id,
      item_id: w.item.id,
      field: 'title',
      local_hash: 'a',
      external_hash: 'c',
    });
    expect(again).toMatchObject({ created: false });
    expect(again.row).toMatchObject({ id: first.row.id, external_hash: 'c' });
    expect(count('sync_conflicts')).toBe(1);
    // A resolved one does not block a new conflict.
    expect(repos.syncConflicts.resolve(first.row.id, 'external', 't')).toBe(true);
    expect(repos.syncConflicts.resolve(first.row.id, 'local', 't')).toBe(false);
    expect(
      repos.syncConflicts.open({
        link_id: w.link.id,
        item_id: w.item.id,
        field: 'title',
        local_hash: 'a',
        external_hash: 'd',
      }).created,
    ).toBe(true);
  });
});

describe('cascades', () => {
  function fill(w: ReturnType<typeof world>) {
    repos.syncConflicts.open({
      link_id: w.link.id,
      item_id: w.item.id,
      field: 'title',
      local_hash: 'a',
      external_hash: 'b',
    });
    repos.syncRuns.start({ source_id: w.source.id, link_id: w.link.id, kind: 'pull' }, 't');
    repos.syncRuns.start({ source_id: w.source.id, kind: 'discover' }, 't');
  }

  test('project deleted: links, items, conflicts and link runs go; source and board stay', () => {
    const w = world();
    fill(w);
    expect(repos.projects.delete(w.project.id)).toBe(true);
    expect(count('sync_links')).toBe(0);
    expect(count('sync_items')).toBe(0);
    expect(count('sync_conflicts')).toBe(0);
    expect(count('sync_runs')).toBe(1);
    expect(count('sync_sources')).toBe(1);
    expect(count('sync_boards')).toBe(1);
  });

  test('card deleted: its item and conflicts go, the link stays', () => {
    const w = world();
    fill(w);
    expect(repos.cards.delete(w.card.id)).toBe(true);
    expect(count('sync_items')).toBe(0);
    expect(count('sync_conflicts')).toBe(0);
    expect(count('sync_links')).toBe(1);
    expect(count('cards')).toBe(0);
  });

  test('source deleted: boards, links, items, conflicts, runs go; project and card stay', () => {
    const w = world();
    fill(w);
    expect(repos.syncSources.delete(w.source.id)).toBe(true);
    for (const table of [
      'sync_boards',
      'sync_links',
      'sync_items',
      'sync_conflicts',
      'sync_runs',
    ]) {
      expect(count(table), table).toBe(0);
    }
    expect(repos.cards.get(w.card.id)).toBeDefined();
    expect(repos.projects.get(w.project.id)).toBeDefined();
  });

  test('connection deleted: the source stays without a connection', () => {
    const w = world();
    const connection = repos.connections.create({ type: 'github', name: 'c' });
    repos.syncSources.update(w.source.id, { connection_id: connection.id });
    repos.connections.delete(connection.id);
    expect(repos.syncSources.get(w.source.id)!.connection_id).toBeNull();
  });
});

describe('repositories', () => {
  test('board discovery upsert: new is created, known keeps its state', () => {
    const w = world();
    const found = repos.syncBoards.upsertDiscovered(
      w.source.id,
      { external_board_id: 'b9', name: 'Neu' },
      'T1',
      'proposed',
    );
    expect(found).toMatchObject({ created: true, row: { state: 'proposed', last_seen_at: 'T1' } });
    repos.syncBoards.setState(found.row.id, 'ignored');
    const again = repos.syncBoards.upsertDiscovered(
      w.source.id,
      { external_board_id: 'b9', name: 'Umbenannt' },
      'T2',
      'proposed',
    );
    expect(again).toMatchObject({
      created: false,
      row: { id: found.row.id, state: 'ignored', name: 'Umbenannt', last_seen_at: 'T2' },
    });
    expect(repos.syncBoards.listBySource(w.source.id, 'ignored')).toHaveLength(1);
    expect(repos.syncBoards.listBySource(w.source.id)).toHaveLength(2);
    expect(repos.syncBoards.findByExternal(w.source.id, 'b9')!.id).toBe(found.row.id);
  });

  test('item upsert compares versions and does not write when nothing changed', () => {
    const w = world();
    const input = {
      link_id: w.link.id,
      external_id: 'e7',
      card_id: null,
      external_version: 'v1',
      local_version: 'L1',
      base_hashes: { title: 'h1' },
    };
    const created = repos.syncItems.upsert({ ...input, now: 'T1' });
    expect(created.outcome).toBe('created');
    const same = repos.syncItems.upsert({ ...input, now: 'T2' });
    expect(same.outcome).toBe('unchanged');
    expect(same.row.last_synced_at).toBe('T1');
    const changed = repos.syncItems.upsert({ ...input, external_version: 'v2', now: 'T3' });
    expect(changed).toMatchObject({
      outcome: 'updated',
      row: { external_version: 'v2', last_synced_at: 'T3', base_hashes: { title: 'h1' } },
    });
    // Omitted values keep what is stored.
    const kept = repos.syncItems.upsert({ link_id: w.link.id, external_id: 'e7', now: 'T4' });
    expect(kept.outcome).toBe('unchanged');
    expect(kept.row.local_version).toBe('L1');
  });

  test('item lookups by external ID, card and page of IDs', () => {
    const w = world();
    expect(repos.syncItems.findByExternal(w.link.id, 'e1')!.id).toBe(w.item.id);
    expect(repos.syncItems.findByCard(w.link.id, w.card.id)!.id).toBe(w.item.id);
    expect(repos.syncItems.listByCard(w.card.id)).toHaveLength(1);
    expect(repos.syncItems.listByExternalIds(w.link.id, ['e1', 'zz']).map((i) => i.id)).toEqual([
      w.item.id,
    ]);
    expect(repos.syncItems.listByExternalIds(w.link.id, [])).toEqual([]);
    expect(repos.syncItems.countByLink(w.link.id)).toBe(1);
    expect(repos.syncItems.deleteByExternal(w.link.id, 'e1')).toBe(true);
    expect(repos.syncItems.deleteByExternal(w.link.id, 'e1')).toBe(false);
  });

  test('links and sources: lookups, due list, recorded run', () => {
    const w = world();
    expect(repos.syncLinks.listBySource(w.source.id)).toHaveLength(1);
    expect(repos.syncLinks.listByBoard(w.board.id)).toHaveLength(1);
    expect(repos.syncLinks.findByBoardAndProject(w.board.id, w.project.id)!.id).toBe(w.link.id);
    expect(repos.syncLinks.due('2030-01-01', 10)).toEqual([]);
    repos.syncLinks.update(w.link.id, { next_run_at: '2026-06-01T00:00:00.000Z' });
    expect(repos.syncLinks.due('2026-05-01T00:00:00.000Z', 10)).toEqual([]);
    expect(repos.syncLinks.due('2026-07-01T00:00:00.000Z', 10)).toHaveLength(1);
    repos.syncLinks.update(w.link.id, { status: 'paused' });
    expect(repos.syncLinks.due('2026-07-01T00:00:00.000Z', 10)).toEqual([]);
    const done = repos.syncLinks.recordRun(w.link.id, {
      last_run_at: 'T',
      next_run_at: null,
      last_error_code: null,
      cursor: 'c1',
    });
    expect(done).toMatchObject({ cursor: 'c1', next_run_at: null });
    repos.syncSources.update(w.source.id, { next_run_at: '2026-06-01T00:00:00.000Z' });
    expect(repos.syncSources.due('2026-07-01T00:00:00.000Z', 10)).toHaveLength(1);
    expect(repos.syncSources.countByStatus()).toEqual({ active: 1, paused: 0, error: 0 });
    expect(repos.syncSources.listByConnector('fake')).toHaveLength(1);
  });

  test('conflicts: open per link, counts, resolve', () => {
    const w = world();
    const c = repos.syncConflicts.open({
      link_id: w.link.id,
      item_id: w.item.id,
      field: 'text',
      local_hash: 'a',
      external_hash: 'b',
      external_version: 'v3',
    });
    expect(repos.syncConflicts.listOpenByLink(w.link.id)).toHaveLength(1);
    expect(repos.syncConflicts.countOpenByLink(w.link.id)).toBe(1);
    expect(repos.syncConflicts.countOpen()).toBe(1);
    expect(repos.syncConflicts.resolve(c.row.id, 'manual', 'T')).toBe(true);
    expect(repos.syncConflicts.listOpenByLink(w.link.id)).toEqual([]);
    expect(repos.syncConflicts.get(c.row.id)).toMatchObject({
      state: 'resolved',
      resolution: 'manual',
      resolved_at: 'T',
    });
    expect(repos.syncConflicts.countOpen()).toBe(0);
  });

  test('runs: newest first, finish only once, crash recovery', () => {
    const w = world();
    const r1 = repos.syncRuns.start(
      { source_id: w.source.id, link_id: w.link.id, kind: 'pull' },
      '2026-01-01',
    );
    const r2 = repos.syncRuns.start(
      { source_id: w.source.id, link_id: w.link.id, kind: 'push' },
      '2026-01-02',
    );
    expect(repos.syncRuns.latestByLink(w.link.id, 1).map((r) => r.id)).toEqual([r2.id]);
    expect(repos.syncRuns.latestBySource(w.source.id, 5)).toHaveLength(2);
    expect(repos.syncRuns.finish(r1.id, { status: 'succeeded', counts: { created: 2 } }, 'T')).toBe(
      true,
    );
    expect(repos.syncRuns.finish(r1.id, { status: 'failed', counts: {} }, 'T')).toBe(false);
    expect(repos.syncRuns.get(r1.id)).toMatchObject({
      status: 'succeeded',
      counts: { created: 2 },
    });
    expect(repos.syncRuns.listRunning().map((r) => r.id)).toEqual([r2.id]);
    expect(repos.syncRuns.failRunning('restart', 'T')).toBe(1);
    expect(repos.syncRuns.get(r2.id)).toMatchObject({ status: 'failed', error_code: 'restart' });
  });

  test('retention helpers: only finished runs and resolved conflicts expire', () => {
    const w = world();
    const old = repos.syncRuns.start({ source_id: w.source.id, kind: 'discover' }, '2026-01-01');
    repos.syncRuns.finish(old.id, { status: 'succeeded', counts: {} }, 'T');
    repos.syncRuns.start({ source_id: w.source.id, kind: 'discover' }, '2026-01-01'); // still running
    repos.syncRuns.start({ source_id: w.source.id, kind: 'discover' }, '2026-06-01');
    expect(repos.syncRuns.countExpired('2026-03-01')).toBe(1);
    expect(repos.syncRuns.deleteExpired('2026-03-01', 10)).toBe(1);
    expect(count('sync_runs')).toBe(2);

    const open = repos.syncConflicts.open({
      link_id: w.link.id,
      item_id: w.item.id,
      field: 'a',
      local_hash: 'x',
      external_hash: 'y',
    });
    const done = repos.syncConflicts.open({
      link_id: w.link.id,
      item_id: w.item.id,
      field: 'b',
      local_hash: 'x',
      external_hash: 'y',
    });
    repos.syncConflicts.resolve(done.row.id, 'local', '2026-01-02');
    expect(repos.syncConflicts.countExpired('2026-03-01')).toBe(1);
    expect(repos.syncConflicts.deleteExpired('2026-03-01', 10)).toBe(1);
    expect(repos.syncConflicts.get(open.row.id)).toBeDefined();
  });
});

describe('upgrade from 0006', () => {
  test('existing data survives and the sync tables appear empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-sync-up-'));
    try {
      const file = join(dir, 'data.db');
      createOldDatabase(file, 6, (client) => {
        client
          .prepare(
            "INSERT INTO projects (id, created_at, updated_at, slug, name, sort) VALUES ('p1','t','t','alt','Alt','a0')",
          )
          .run();
        expect(
          client.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'sync_links'").get(),
        ).toEqual({ n: 0 });
      });
      const upgraded = openDatabase(file);
      try {
        const tables = upgraded.$client
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'sync_%'")
          .pluck()
          .all();
        expect(tables.sort()).toEqual([
          'sync_boards',
          'sync_conflicts',
          'sync_items',
          'sync_links',
          'sync_outbox',
          'sync_runs',
          'sync_sources',
        ]);
        const repo = createRepositories(upgraded);
        expect(repo.projects.findBySlug('alt')).toBeDefined();
        expect(repo.syncSources.list()).toEqual([]);
        // A second start changes nothing.
        upgraded.$client.close();
        openDatabase(file).$client.close();
      } finally {
        if (upgraded.$client.open) upgraded.$client.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
