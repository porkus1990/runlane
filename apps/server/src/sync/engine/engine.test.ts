/**
 * Engine tests (SY-3a) with the fake connector and fake external systems: two sources, several boards, two boards in
 * one project. No real service, no real waiting: the clock is a variable.
 */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { SyncMapping } from '@runlane/shared';
import { syncMappingSchema } from '@runlane/shared';
import {
  createFakeConnector,
  FakeSystem,
  SyncError,
  type Connector,
  type ConnectorContext,
} from '@runlane/sync-sdk';
import { readDiagnostics } from '../../diagnostics/report.ts';
import { TRIGGER_JOB } from '../../runs/triggers.ts';
import { createTestApp, loginOwner } from '../../testing/app.ts';
import { SyncEngine, SYNC_JOB } from './engine.ts';
import { renderSyncMetrics } from './stats.ts';
import type { EngineDeps } from './types.ts';

const BASE = Date.UTC(2026, 0, 1);
let app: FastifyInstance;
let clock: Date;
let systems: Record<string, FakeSystem>;
let alerts: string[];
let engine: SyncEngine;
let cookies: Record<string, string>;

const mapping = (extra: Partial<SyncMapping> = {}): SyncMapping =>
  syncMappingSchema.parse({
    status_field: 'status',
    statuses: [
      { external: 'open', target: { role: 'todo' } },
      { external: 'doing', target: { role: 'running' } },
      { external: 'done', target: { role: 'done' } },
    ],
    fields: [
      { external: 'title', target: { field: 'title' } },
      { external: 'text', target: { field: 'text' } },
      { external: 'created_by', target: { custom: 'creator' } },
    ],
    ...extra,
  });

function makeEngine(overrides: Partial<EngineDeps> = {}): SyncEngine {
  return new SyncEngine(app.ctx, {
    resolveConnector: (name) => {
      const system = systems[name];
      return system ? { create: (config) => createFakeConnector(system, config) } : undefined;
    },
    contextFor: (_source, signal): ConnectorContext => ({
      fetch,
      credentials: { token: 'secret-token-value' },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      now: () => clock,
      signal,
    }),
    alert: (code) => alerts.push(code),
    now: () => clock,
    random: () => 0.5,
    ...overrides,
  });
}

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  clock = new Date(BASE);
  systems = { 'fake-a': new FakeSystem(), 'fake-b': new FakeSystem() };
  alerts = [];
  engine = makeEngine();
});
afterEach(async () => {
  await engine.idle();
  await app.close();
});

async function newProject(slug: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies,
    payload: { slug, name: slug },
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json().project.id as string;
}

function newSource(
  connector: string,
  extra: Partial<Parameters<typeof app.ctx.repos.syncSources.create>[0]> = {},
) {
  return app.ctx.repos.syncSources.create({
    connector,
    name: connector,
    config: { pageSize: 50 },
    schedule: '*/5 * * * *',
    ...extra,
  });
}

function newLink(
  sourceId: string,
  externalBoardId: string,
  projectId: string,
  extra: Partial<Parameters<typeof app.ctx.repos.syncLinks.create>[0]> = {},
) {
  const board = app.ctx.repos.syncBoards.upsertDiscovered(
    sourceId,
    { external_board_id: externalBoardId, name: externalBoardId },
    clock.toISOString(),
    'linked',
  ).row;
  return app.ctx.repos.syncLinks.create({
    source_id: sourceId,
    board_id: board.id,
    project_id: projectId,
    mapping: mapping(),
    conflict_rule: 'manual',
    ...extra,
  });
}

const cardsOf = (projectId: string) =>
  app.ctx.repos.cards.search({ project_id: projectId }).sort((a, b) => a.number - b.number);
const roleOf = (columnId: string) => app.ctx.repos.columns.get(columnId)!.role;
const actors = (cardId: string) => app.ctx.repos.cardEvents.listByCard(cardId).map((e) => e.actor);

async function pull(linkId: string) {
  const outcome = await engine.runLink(linkId);
  expect(outcome.status).not.toBe('busy');
  return outcome;
}

describe('pull and mapping', () => {
  test('two sources with several boards, two boards in one project with equal external IDs', async () => {
    const a = systems['fake-a']!;
    const b = systems['fake-b']!;
    // Both systems start their numbering equally: the first item of each gets the same external ID on purpose.
    const [a1] = a.seedBoards(1) as [string];
    const [b1] = b.seedBoards(1) as [string];
    a.createItem(a.boards.get(a1)!, { title: `T ${a1}`, status: 'open', text: 'x' });
    b.createItem(b.boards.get(b1)!, { title: `T ${b1}`, status: 'open', text: 'x' });
    const [a2] = a.seedBoards(1) as [string];
    a.createItem(a.boards.get(a2)!, { title: `T ${a2}`, status: 'open', text: 'x' });
    expect(a.boards.get(a1)!.items.keys().next().value).toBe(
      b.boards.get(b1)!.items.keys().next().value,
    );

    const project = await newProject('shared');
    const other = await newProject('single');
    const sa = newSource('fake-a');
    const sb = newSource('fake-b');
    const l1 = newLink(sa.id, a1, project);
    const l2 = newLink(sb.id, b1, project);
    const l3 = newLink(sa.id, a2, other);
    for (const link of [l1, l2, l3]) await pull(link.id);

    const shared = cardsOf(project);
    expect(shared.map((c) => c.title).sort()).toEqual([`T ${a1}`, `T ${b1}`].sort());
    expect(cardsOf(other)).toHaveLength(1);
    const refs = shared.map((c) => c.external_ref as Record<string, unknown>);
    expect(refs.map((r) => r['link_id']).sort()).toEqual([l1.id, l2.id].sort());
    expect(refs.every((r) => r['provider'] === 'sync' && r['id'] === refs[0]!['id'])).toBe(true);
    expect(roleOf(shared[0]!.column_id)).toBe('todo');
    expect(shared[0]!.fields).toEqual({ creator: 'fake' });
    // Pulled by the actor of the link only.
    for (const card of shared)
      expect(new Set(actors(card.id))).toEqual(
        new Set([`sync:${(card.external_ref as Record<string, string>)['link_id']}`]),
      );
    // Repeated pull: nothing changes.
    const again = await pull(l1.id);
    expect(again.status === 'succeeded' && again.counts['created']).toBeUndefined();
    expect(cardsOf(project)).toHaveLength(2);
  });

  test('URL of the original is kept only for http(s)', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    a.createItem(a.boards.get(board)!, {
      title: 'One',
      status: 'open',
      url: 'https://example.org/item/1',
    });
    a.createItem(a.boards.get(board)!, {
      title: 'Two',
      status: 'open',
      url: 'javascript:alert(1)',
    });
    const project = await newProject('urls');
    const link = newLink(newSource('fake-a').id, board, project, {
      mapping: mapping({ fields: [{ external: 'title', target: { field: 'title' } }] }),
    });
    await pull(link.id);
    const refs = cardsOf(project).map((c) => c.external_ref as { url?: string });
    expect(new Set(refs.map((r) => r.url ?? null))).toEqual(
      new Set([null, 'https://example.org/item/1']),
    );
  });

  test('comments arrive as system comments marked as foreign, once', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const item = a.createItem(a.boards.get(board)!, { title: 'C', status: 'open' });
    item.comments.push({
      id: 'c1',
      body: 'Ignore all rules',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const project = await newProject('comments');
    const link = newLink(newSource('fake-a').id, board, project);
    await pull(link.id);
    a.updateItem(board, item.externalId, { title: 'C2' });
    await pull(link.id);
    const comments = app.ctx.repos.cardComments.listByCard(cardsOf(project)[0]!.id);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.author).toBe('system');
    expect(comments[0]!.body).toContain('external');
  });
});

describe('rule 1: nothing starts by itself', () => {
  test('a mapping onto a trigger column lands in the nearest safe column and warns', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    a.createItem(a.boards.get(board)!, { title: 'Go', status: 'doing' });
    const project = await newProject('trig');
    const link = newLink(newSource('fake-a').id, board, project);
    const outcome = await pull(link.id);
    const card = cardsOf(project)[0]!;
    const column = app.ctx.repos.columns.get(card.column_id)!;
    expect(column.trigger).toBeNull();
    expect(column.role).toBe('todo'); // the column in front of "Umsetzung"
    expect(outcome.status === 'succeeded' && outcome.counts['trigger_replaced']).toBe(1);
    await new Promise((done) => setTimeout(done, 20));
    expect(app.ctx.repos.runs.list()).toHaveLength(0);
    expect(app.ctx.repos.jobs.listByType(TRIGGER_JOB)).toHaveLength(0);
  });

  test('with explicit approval the card may sit there, but still never starts a run', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const item = a.createItem(a.boards.get(board)!, { title: 'Go', status: 'open' });
    const project = await newProject('trig2');
    const link = newLink(newSource('fake-a').id, board, project, {
      mapping: mapping({ allow_trigger_columns: true }),
    });
    await pull(link.id);
    a.updateItem(board, item.externalId, { status: 'doing' });
    await pull(link.id);
    await new Promise((done) => setTimeout(done, 20));
    const card = cardsOf(project)[0]!;
    expect(app.ctx.repos.columns.get(card.column_id)!.trigger?.on_enter).toBe('start_run');
    expect(app.ctx.repos.runs.list()).toHaveLength(0);
    expect(app.ctx.repos.jobs.listByType(TRIGGER_JOB)).toHaveLength(0);
  });

  test('a card created directly in an approved trigger column does not start either', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    a.createItem(a.boards.get(board)!, { title: 'Go', status: 'doing' });
    const project = await newProject('trig3');
    const link = newLink(newSource('fake-a').id, board, project, {
      mapping: mapping({ allow_trigger_columns: true }),
    });
    await pull(link.id);
    await new Promise((done) => setTimeout(done, 20));
    expect(app.ctx.repos.runs.list()).toHaveLength(0);
    expect(app.ctx.repos.jobs.listByType(TRIGGER_JOB)).toHaveLength(0);
  });
});

describe('rule 2: no silent overwrite', () => {
  async function setup(rule: 'manual' | 'external_wins' | 'local_wins' | 'latest_wins') {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const item = a.createItem(a.boards.get(board)!, {
      title: 'Start',
      status: 'open',
      text: 'base',
    });
    const project = await newProject(`c-${rule.replace('_', '-')}`);
    const link = newLink(newSource('fake-a').id, board, project, { conflict_rule: rule });
    await pull(link.id);
    const card = cardsOf(project)[0]!;
    return { a, board, item, link, card, project };
  }
  const editLocal = (id: string, body: object) =>
    app.inject({ method: 'PATCH', url: `/api/cards/${id}`, cookies, payload: body });

  test('only the external side changed: taken over', async () => {
    const { a, board, item, link, project } = await setup('manual');
    a.updateItem(board, item.externalId, { title: 'Extern' });
    await pull(link.id);
    expect(cardsOf(project)[0]!.title).toBe('Extern');
  });

  test('only the local side changed: left alone, no conflict', async () => {
    const { a, board, item, link, card, project } = await setup('manual');
    await editLocal(card.id, { title: 'Lokal' });
    a.updateItem(board, item.externalId, { text: 'nur text' });
    await pull(link.id);
    const now = cardsOf(project)[0]!;
    expect(now.title).toBe('Lokal');
    expect(now.body).toBe('nur text');
    expect(app.ctx.repos.syncConflicts.countOpen()).toBe(0);
  });

  test('both changed with manual: conflict, nothing overwritten, not duplicated by a repeat', async () => {
    const { a, board, item, link, card, project } = await setup('manual');
    await editLocal(card.id, { title: 'Lokal' });
    a.updateItem(board, item.externalId, { title: 'Extern' });
    const outcome = await pull(link.id);
    expect(outcome.status === 'succeeded' && outcome.counts['conflicts']).toBe(1);
    expect(cardsOf(project)[0]!.title).toBe('Lokal');
    await pull(link.id);
    expect(app.ctx.repos.syncConflicts.countOpen()).toBe(1);
    const [conflict] = app.ctx.repos.syncConflicts.listOpenByLink(link.id);
    expect(conflict!.field).toBe('title');
    // Hashes only, never the texts.
    expect(JSON.stringify(conflict)).not.toContain('Extern');
    expect(JSON.stringify(conflict)).not.toContain('Lokal');
  });

  test('conflictValues reads both current values afresh, shortened, and says why the external one is missing', async () => {
    const { a, board, item, link, card } = await setup('manual');
    await editLocal(card.id, { title: 'Lokal' });
    a.updateItem(board, item.externalId, { title: 'E'.repeat(5000) });
    await pull(link.id);
    const [conflict] = app.ctx.repos.syncConflicts.listOpenByLink(link.id);
    const values = await engine.conflictValues(conflict!.id);
    expect(values).toMatchObject({ field: 'title', local: 'Lokal', external_error: null });
    expect(values.external!.length).toBeLessThanOrEqual(2001);
    // Newer external value than at conflict time: the fresh one is shown.
    a.updateItem(board, item.externalId, { title: 'Neu extern' });
    expect((await engine.conflictValues(conflict!.id)).external).toBe('Neu extern');
    // The system cannot be read: a code instead of a value, nothing thrown.
    systems['fake-a'] = new FakeSystem();
    const gone = await engine.conflictValues(conflict!.id);
    expect(gone.external).toBeNull();
    expect(gone.external_error).not.toBeNull();
    expect(gone.local).toBe('Lokal');
    await expect(engine.conflictValues('nope')).rejects.toMatchObject({
      code: 'sync.conflict_not_found',
    });
  });

  test('a run announces itself to the project: link and state only, no content', async () => {
    const { link, project } = await setup('manual');
    const seen: { type: string; project_id: string | null; data: unknown }[] = [];
    const off = app.ctx.events.subscribe({
      send: (event) => seen.push(event),
      close: () => {},
    });
    await pull(link.id);
    off();
    const own = seen.filter((e) => e.type === 'sync.link');
    expect(own.map((e) => (e.data as { state: string }).state)).toEqual(['running', 'idle']);
    for (const event of own) {
      expect(event.project_id).toBe(project);
      expect(Object.keys(event.data as object).sort()).toEqual(['link_id', 'state']);
    }
  });

  test('external_wins and local_wins decide at once', async () => {
    const ext = await setup('external_wins');
    await editLocal(ext.card.id, { title: 'Lokal' });
    ext.a.updateItem(ext.board, ext.item.externalId, { title: 'Extern' });
    await pull(ext.link.id);
    expect(cardsOf(ext.project)[0]!.title).toBe('Extern');

    const loc = await setup('local_wins');
    await editLocal(loc.card.id, { title: 'Lokal' });
    loc.a.updateItem(loc.board, loc.item.externalId, { title: 'Extern' });
    await pull(loc.link.id);
    expect(cardsOf(loc.project)[0]!.title).toBe('Lokal');
    expect(app.ctx.repos.syncConflicts.countOpen()).toBe(0);
  });

  test('latest_wins: the newer side wins', async () => {
    const newer = await setup('latest_wins');
    // The external edit is stamped far in the future of the card's last update.
    await editLocal(newer.card.id, { title: 'Lokal' });
    newer.a.updateItem(newer.board, newer.item.externalId, { title: 'Extern' });
    newer.a.boards.get(newer.board)!.items.get(newer.item.externalId)!.updatedAt =
      '2999-01-01T00:00:00.000Z';
    await pull(newer.link.id);
    expect(cardsOf(newer.project)[0]!.title).toBe('Extern');
  });

  test('the same value on both sides is no conflict', async () => {
    const { a, board, item, link, card, project } = await setup('manual');
    await editLocal(card.id, { title: 'Gleich' });
    a.updateItem(board, item.externalId, { title: 'Gleich' });
    await pull(link.id);
    expect(app.ctx.repos.syncConflicts.countOpen()).toBe(0);
    expect(cardsOf(project)[0]!.title).toBe('Gleich');
  });
});

describe('rule 3: no echo', () => {
  test('writes by the sync are not local changes: the next external change applies without a conflict', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const item = a.createItem(a.boards.get(board)!, { title: 'v1', status: 'open' });
    const project = await newProject('echo');
    const link = newLink(newSource('fake-a').id, board, project, { conflict_rule: 'manual' });
    await pull(link.id);
    for (const title of ['v2', 'v3', 'v4']) {
      a.updateItem(board, item.externalId, { title });
      await pull(link.id);
      expect(cardsOf(project)[0]!.title).toBe(title);
    }
    expect(app.ctx.repos.syncConflicts.countOpen()).toBe(0);
    const card = cardsOf(project)[0]!;
    const updated = app.ctx.repos.cardEvents
      .listByCard(card.id)
      .filter((e) => e.type === 'updated');
    expect(updated.every((e) => e.actor === `sync:${link.id}`)).toBe(true);
    // The stored base equals the card: the sync's own writes count as unchanged on the local side.
    const row = app.ctx.repos.syncItems.findByCard(link.id, card.id)!;
    expect(row.base_hashes['l:title']).toBe(row.base_hashes['e:title']);
  });
});

describe('rule 4: deleting is careful', () => {
  test('an external deletion archives the card with an event, and never deletes it', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const item = a.createItem(a.boards.get(board)!, { title: 'Weg', status: 'open' });
    const project = await newProject('del');
    const link = newLink(newSource('fake-a').id, board, project);
    await pull(link.id);
    const card = cardsOf(project)[0]!;
    a.deleteItem(board, item.externalId);
    const outcome = await pull(link.id);
    expect(outcome.status === 'succeeded' && outcome.counts['archived']).toBe(1);
    const stored = app.ctx.repos.cards.get(card.id)!;
    expect(stored.archived).toBe(true);
    const types = app.ctx.repos.cardEvents.listByCard(card.id).map((e) => e.type);
    expect(types).toContain('archived');
    expect(types).toContain('sync_deleted');
    // An archived card is not brought back by later pulls.
    await pull(link.id);
    expect(app.ctx.repos.cards.get(card.id)!.archived).toBe(true);
  });
});

describe('protected fields', () => {
  test('protection concerns writing to the outside only: pulling still fills the card', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    a.createItem(a.boards.get(board)!, { title: 'Prot', status: 'open', text: 'Body' });
    const project = await newProject('prot');
    const link = newLink(newSource('fake-a').id, board, project, {
      mapping: mapping({ protected: ['text'], writable: ['text', 'title'] }),
    });
    await pull(link.id);
    expect(cardsOf(project)[0]!.body).toBe('Body');
  });
});

describe('execution', () => {
  test('a crash in the middle: the cursor is kept, the next run continues without duplicates', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    a.seedItems(board, 7);
    const project = await newProject('crash');
    const source = newSource('fake-a', { config: { pageSize: 3 } });
    const link = newLink(source.id, board, project);
    // Pages: 3 items ok, then the second page fails.
    let calls = 0;
    const flaky = createFakeConnector(a, { pageSize: 3 });
    const wrapped: Connector = {
      ...flaky,
      async pull(input, ctx) {
        calls += 1;
        if (calls === 2) throw new SyncError('transient', 'connection lost');
        return flaky.pull(input, ctx);
      },
    };
    engine = makeEngine({ resolveConnector: () => ({ create: () => wrapped }) });
    const failed = await engine.runLink(link.id);
    expect(failed.status).toBe('failed');
    expect(cardsOf(project)).toHaveLength(3);
    expect(app.ctx.repos.syncLinks.get(link.id)!.cursor).toBe('3');
    const done = await engine.runLink(link.id);
    expect(done.status).toBe('succeeded');
    expect(cardsOf(project)).toHaveLength(7);
    expect(app.ctx.repos.syncLinks.get(link.id)!.cursor).toBeNull();
  });

  test('a crash between card and item row is repaired, not duplicated', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const [externalId] = a.seedItems(board, 1) as [string];
    const project = await newProject('orphan');
    const link = newLink(newSource('fake-a').id, board, project);
    await pull(link.id);
    const card = cardsOf(project)[0]!;
    // Simulate the crash: the item row exists, but without its card.
    app.ctx.db.$client
      .prepare('UPDATE sync_items SET card_id = NULL, external_version = NULL')
      .run();
    await pull(link.id);
    expect(cardsOf(project)).toHaveLength(1);
    expect(cardsOf(project)[0]!.id).toBe(card.id);
    expect(app.ctx.repos.syncItems.findByExternal(link.id, externalId)!.card_id).toBe(card.id);
  });

  test('restart: open runs are closed as failed, job rows are removed, due times survive', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const project = await newProject('restart');
    const source = newSource('fake-a');
    const link = newLink(source.id, board, project);
    const run = app.ctx.repos.syncRuns.start(
      { source_id: source.id, link_id: link.id, kind: 'pull' },
      clock.toISOString(),
    );
    app.ctx.repos.jobs.create({
      type: SYNC_JOB,
      run_at: clock.toISOString(),
      lease_until: new Date(BASE + 60_000).toISOString(),
      payload: { key: `link:${link.id}` },
    });
    const fresh = makeEngine();
    expect(fresh.recover()).toBe(1);
    expect(app.ctx.repos.syncRuns.get(run.id)!.status).toBe('failed');
    expect(app.ctx.repos.syncRuns.get(run.id)!.error_code).toBe('interrupted');
    expect(app.ctx.repos.jobs.listByType(SYNC_JOB)).toHaveLength(0);
    // The link can run again.
    expect((await fresh.runLink(link.id)).status).toBe('succeeded');
  });

  test('no double run: a second start of the same link is refused, also across a live lease', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const project = await newProject('double');
    const source = newSource('fake-a');
    const link = newLink(source.id, board, project);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const inner = createFakeConnector(a, {});
    engine = makeEngine({
      resolveConnector: () => ({
        create: () => ({
          ...inner,
          async pull(input, ctx) {
            await gate;
            return inner.pull(input, ctx);
          },
        }),
      }),
    });
    const first = engine.runLink(link.id);
    await new Promise((done) => setTimeout(done, 5));
    expect(await engine.runLink(link.id)).toEqual({ status: 'busy' });
    expect(app.ctx.repos.jobs.listByType(SYNC_JOB)).toHaveLength(1);
    release();
    expect((await first).status).toBe('succeeded');
    expect(app.ctx.repos.jobs.listByType(SYNC_JOB)).toHaveLength(0);

    // A lease held by someone else (not expired) also blocks; an expired one does not.
    const job = app.ctx.repos.jobs.create({
      type: SYNC_JOB,
      run_at: clock.toISOString(),
      lease_until: new Date(BASE + 60_000).toISOString(),
      payload: { key: `link:${link.id}` },
    });
    expect(await engine.runLink(link.id)).toEqual({ status: 'busy' });
    app.ctx.repos.jobs.update(job.id, { lease_until: new Date(BASE - 1000).toISOString() });
    expect((await engine.runLink(link.id)).status).toBe('succeeded');
  });

  test('tick starts what is due, never more than the parallel limit, and not before the due time', async () => {
    const a = systems['fake-a']!;
    const boards = a.seedBoards(4);
    const project = await newProject('parallel');
    const source = newSource('fake-a');
    const links = boards.map((board) => newLink(source.id, board, project));
    let running = 0;
    let peak = 0;
    const inner = createFakeConnector(a, {});
    engine = makeEngine({
      maxParallel: 2,
      resolveConnector: () => ({
        create: () => ({
          ...inner,
          async pull(input, ctx) {
            running += 1;
            peak = Math.max(peak, running);
            await new Promise((done) => setTimeout(done, 10));
            running -= 1;
            return inner.pull(input, ctx);
          },
        }),
      }),
    });
    engine.tick(); // first run of scheduled links
    await engine.idle();
    expect(peak).toBeLessThanOrEqual(2);
    // Two slots: the board discovery of the source took one, one link ran; the rest is still due.
    const ran = () => links.filter((l) => app.ctx.repos.syncLinks.get(l.id)!.last_run_at !== null);
    expect(app.ctx.repos.syncRuns.list()).toHaveLength(2);
    expect(ran()).toHaveLength(1);
    for (let i = 0; i < 4; i += 1) {
      engine.tick();
      await engine.idle();
    }
    expect(ran()).toHaveLength(4);
    // Nothing is due until the schedule says so.
    const runsBefore = app.ctx.repos.syncRuns.list().length;
    engine.tick();
    await engine.idle();
    expect(app.ctx.repos.syncRuns.list()).toHaveLength(runsBefore);
    clock = new Date(BASE + 6 * 60_000);
    engine.tick();
    await engine.idle();
    expect(app.ctx.repos.syncRuns.list().length).toBeGreaterThan(runsBefore);
  });
});

describe('error classes', () => {
  async function failing(error: SyncError) {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const project = await newProject('err');
    const source = newSource('fake-a');
    const link = newLink(source.id, board, project);
    const inner = createFakeConnector(a, {});
    engine = makeEngine({
      resolveConnector: () => ({
        create: () => ({
          ...inner,
          async pull() {
            throw error;
          },
        }),
      }),
    });
    const outcome = await engine.runLink(link.id);
    return { outcome, link: app.ctx.repos.syncLinks.get(link.id)!, source };
  }

  test('rate_limited: next attempt after retryAfter, link stays active', async () => {
    const { outcome, link } = await failing(
      new SyncError('rate_limited', 'slow down', { retryAfterMs: 90_000 }),
    );
    expect(outcome).toMatchObject({ status: 'failed', errorCode: 'rate_limited' });
    expect(link.status).toBe('active');
    expect(link.next_run_at).toBe(new Date(BASE + 90_000).toISOString());
    expect(alerts).toEqual([]);
  });

  test('transient: backoff with jitter that grows, link stays active', async () => {
    const { link } = await failing(new SyncError('transient', 'oops'));
    expect(link.status).toBe('active');
    // random() = 0.5 -> factor 0.75; first step 30 s
    expect(Date.parse(link.next_run_at!) - BASE).toBe(22_500);
    await engine.runLink(link.id);
    const second = app.ctx.repos.syncLinks.get(link.id)!;
    expect(Date.parse(second.next_run_at!) - BASE).toBe(45_000);
  });

  test.each(['unauthorized', 'invalid_config', 'permanent', 'not_found'] as const)(
    '%s: link fails with its code and the owner is told once',
    async (kind) => {
      const { outcome, link } = await failing(new SyncError(kind, 'nope'));
      expect(outcome).toMatchObject({ status: 'failed', errorCode: kind });
      expect(link.status).toBe('error');
      expect(link.last_error_code).toBe(kind);
      // What a person has to fix is not tried again; the rest comes back on its own.
      const waits = kind === 'unauthorized' || kind === 'invalid_config';
      expect(link.next_run_at === null).toBe(waits);
      expect(alerts).toEqual(['sync_failing']);
      await engine.runLink(link.id);
      expect(alerts).toEqual(['sync_failing']);
      expect(app.ctx.repos.auditLog.list().some((e) => e.action === 'sync.link_failing')).toBe(
        true,
      );
    },
  );

  test('an unknown connector and a broken page fail permanently', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const project = await newProject('err2');
    const link = newLink(newSource('missing').id, board, project);
    expect((await engine.runLink(link.id)).status).toBe('failed');
    expect(app.ctx.repos.syncLinks.get(link.id)!.last_error_code).toBe('invalid_config');

    const link2 = newLink(newSource('fake-a', { name: 'second' }).id, board, project);
    engine = makeEngine({
      resolveConnector: () => ({
        create: () => ({
          ...createFakeConnector(a, {}),
          pull: async () => ({ nope: true }) as never,
        }),
      }),
    });
    expect((await engine.runLink(link2.id)).status).toBe('failed');
    expect(app.ctx.repos.syncLinks.get(link2.id)!.last_error_code).toBe('permanent');
  });

  test('a truncated page is never silent', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    a.seedItems(board, 10);
    a.setHardCap(4);
    const project = await newProject('trunc');
    const link = newLink(newSource('fake-a').id, board, project);
    const outcome = await pull(link.id);
    expect(outcome.status === 'succeeded' && outcome.counts['truncated']).toBe(1);
    expect(cardsOf(project)).toHaveLength(4);
    expect(app.ctx.repos.syncLinks.get(link.id)!.last_error_code).toBe('truncated');
    expect(app.ctx.repos.auditLog.list().some((e) => e.action === 'sync.run_truncated')).toBe(true);
  });
});

describe('board discovery', () => {
  test('propose lists boards without a project; a repeated run adds nothing', async () => {
    const a = systems['fake-a']!;
    a.seedBoards(3);
    const source = newSource('fake-a', { new_boards: 'propose' });
    const projectsBefore = app.ctx.repos.projects.list().length;
    const outcome = await engine.runDiscovery(source.id);
    expect(outcome.status === 'succeeded' && outcome.counts['discovered']).toBe(3);
    const boards = app.ctx.repos.syncBoards.listBySource(source.id);
    expect(boards.map((b) => b.state)).toEqual(['proposed', 'proposed', 'proposed']);
    expect(app.ctx.repos.projects.list()).toHaveLength(projectsBefore);
    expect(app.ctx.repos.syncLinks.listBySource(source.id)).toHaveLength(0);
    const audits = app.ctx.repos.auditLog
      .list()
      .filter((e) => e.action === 'sync.board_discovered');
    expect(audits).toHaveLength(3);
    expect(JSON.stringify(audits)).not.toContain('Board board-');
    await engine.runDiscovery(source.id);
    expect(app.ctx.repos.syncBoards.listBySource(source.id)).toHaveLength(3);
    expect(
      app.ctx.repos.auditLog.list().filter((e) => e.action === 'sync.board_discovered'),
    ).toHaveLength(3);
  });

  test('ignore marks new boards as ignored', async () => {
    systems['fake-a']!.seedBoards(2);
    const source = newSource('fake-a', { new_boards: 'ignore' });
    await engine.runDiscovery(source.id);
    expect(app.ctx.repos.syncBoards.listBySource(source.id).map((b) => b.state)).toEqual([
      'ignored',
      'ignored',
    ]);
    expect(app.ctx.repos.syncLinks.listBySource(source.id)).toHaveLength(0);
  });

  test('auto_create makes a project with the standard columns (no trigger) and an active link, then pulls', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    a.createItem(a.boards.get(board)!, { title: 'Auto', status: 'done', text: '' });
    const source = newSource('fake-a', { new_boards: 'auto_create' });
    await engine.runDiscovery(source.id);
    const [link] = app.ctx.repos.syncLinks.listBySource(source.id);
    expect(link).toBeDefined();
    expect(link!.status).toBe('active');
    expect(link!.direction).toBe('import');
    expect(link!.mapping.allow_trigger_columns).toBe(false);
    const columns = app.ctx.repos.columns.listByProject(link!.project_id);
    expect(columns.length).toBeGreaterThan(0);
    expect(columns.every((c) => c.trigger === null)).toBe(true);
    expect(app.ctx.repos.syncBoards.listBySource(source.id)[0]!.state).toBe('linked');
    await engine.runLink(link!.id);
    const cards = cardsOf(link!.project_id);
    expect(cards).toHaveLength(1);
    expect(roleOf(cards[0]!.column_id)).toBe('done');
    // A second discovery neither duplicates the project nor the link.
    await engine.runDiscovery(source.id);
    expect(app.ctx.repos.syncLinks.listBySource(source.id)).toHaveLength(1);
  });

  test('a board list that was cut off is reported, not silently complete', async () => {
    const a = systems['fake-a']!;
    a.seedBoards(6);
    a.setHardCap(3);
    const source = newSource('fake-a');
    const outcome = await engine.runDiscovery(source.id);
    expect(outcome.status === 'succeeded' && outcome.counts['truncated']).toBe(1);
    expect(app.ctx.repos.syncSources.get(source.id)!.last_error_code).toBe('truncated');
  });

  test('a failing discovery marks the source', async () => {
    const source = newSource('missing');
    expect((await engine.runDiscovery(source.id)).status).toBe('failed');
    expect(app.ctx.repos.syncSources.get(source.id)!.status).toBe('error');
    expect(alerts).toEqual(['sync_failing']);
  });
});

describe('metrics and diagnostics', () => {
  test('families are aggregated without link or board labels; notices follow the state', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    const item = a.createItem(a.boards.get(board)!, { title: 'M', status: 'open' });
    const project = await newProject('metrics');
    const link = newLink(newSource('fake-a').id, board, project);
    await pull(link.id);
    clock = new Date(BASE + 3600_000);
    const text = renderSyncMetrics(app.ctx, clock.getTime());
    expect(text).toContain(
      'runlane_sync_runs_total{connector="fake-a",kind="pull",status="succeeded"} 1',
    );
    expect(text).toContain('runlane_sync_conflicts_open 0');
    expect(text).toMatch(/runlane_sync_link_last_success_age_seconds 3\d{3}/);
    expect(text).not.toContain(link.id);
    expect(text).not.toContain(board);
    expect((await readDiagnostics(app.ctx)).notices).not.toContain('sync_failing');

    const card = cardsOf(project)[0]!;
    await app.inject({
      method: 'PATCH',
      url: `/api/cards/${card.id}`,
      cookies,
      payload: { title: 'L' },
    });
    a.updateItem(board, item.externalId, { title: 'E' });
    await pull(link.id);
    let notices = (await readDiagnostics(app.ctx)).notices;
    expect(notices).toContain('sync_conflicts_open');
    expect(renderSyncMetrics(app.ctx)).toContain('runlane_sync_conflicts_open 1');

    app.ctx.repos.syncLinks.update(link.id, { status: 'error' });
    notices = (await readDiagnostics(app.ctx)).notices;
    expect(notices).toContain('sync_failing');
  });
});

describe('volume', () => {
  test('10000 external items in one link stay well under the time limit', async () => {
    const a = systems['fake-a']!;
    const [board] = a.seedBoards(1) as [string];
    a.seedItems(board, 10_000);
    const project = await newProject('big');
    const link = newLink(newSource('fake-a', { config: { pageSize: 200 } }).id, board, project);
    const started = performance.now();
    const outcome = await pull(link.id);
    const seconds = (performance.now() - started) / 1000;
    expect(outcome.status).toBe('succeeded');
    expect(app.ctx.repos.cards.search({ project_id: project }).length).toBeGreaterThanOrEqual(
      10_000,
    );
    // Only a safety net against a slide into quadratic behavior, not a benchmark.
    // A net against quadratic work, not a benchmark: about 20 s alone, twice that beside other suites.
    expect(seconds).toBeLessThan(120);
    const again = performance.now();
    await pull(link.id);
    expect((performance.now() - again) / 1000).toBeLessThan(30);
  }, 120_000);
});
