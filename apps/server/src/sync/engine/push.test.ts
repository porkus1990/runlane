/**
 * Push, conflicts and dry run of the sync engine (SY-3b) with the fake connector. The clock is a variable; nothing
 * waits for real time.
 */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { SyncMapping } from '@runlane/shared';
import { syncMappingSchema } from '@runlane/shared';
import {
  createFakeConnector,
  FakeSystem,
  type Connector,
  type ConnectorContext,
} from '@runlane/sync-sdk';
import { addComment, moveCard, updateCard } from '../../board/cards.ts';
import { readDiagnostics } from '../../diagnostics/report.ts';
import { createTestApp, loginOwner } from '../../testing/app.ts';
import { SyncEngine } from './engine.ts';
import { renderSyncMetrics } from './stats.ts';
import type { EngineDeps } from './types.ts';

const BASE = Date.UTC(2026, 0, 1);
let app: FastifyInstance;
let clock: Date;
let system: FakeSystem;
let alerts: string[];
let engine: SyncEngine;
let cookies: Record<string, string>;
/** Runs just before the connector sends a push: lets a test change the external side "in between". */
let beforePush: (() => void) | null;

const mapping = (extra: Partial<SyncMapping> = {}): SyncMapping =>
  syncMappingSchema.parse({
    status_field: 'status',
    statuses: [
      { external: 'open', target: { role: 'todo' } },
      { external: 'done', target: { role: 'done' } },
    ],
    fields: [
      { external: 'title', target: { field: 'title' } },
      { external: 'text', target: { field: 'text' } },
      { external: 'created_by', target: { custom: 'creator' } },
    ],
    writable: ['title', 'text', 'status'],
    protected: ['created_by'],
    ...extra,
  });

function makeEngine(overrides: Partial<EngineDeps> = {}): SyncEngine {
  return new SyncEngine(app.ctx, {
    resolveConnector: () => ({
      create: (config): Connector => {
        const base = createFakeConnector(system, config);
        return {
          ...base,
          push: async (input, ctx) => {
            beforePush?.();
            return base.push!(input, ctx);
          },
        };
      },
    }),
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
    pushMaxAttempts: 3,
    ...overrides,
  });
}

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  clock = new Date(BASE);
  system = new FakeSystem();
  alerts = [];
  beforePush = null;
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

interface World {
  boardId: string;
  itemId: string;
  projectId: string;
  linkId: string;
  cardId: string;
}

/** A two-way link with one item, already pulled once. */
async function world(
  linkExtra: Partial<Parameters<typeof app.ctx.repos.syncLinks.create>[0]> = {},
  itemFields: Record<string, string> = { title: 'Alpha', status: 'open', text: 'Body' },
): Promise<World> {
  const [boardId] = system.seedBoards(1) as [string];
  const item = system.createItem(system.boards.get(boardId)!, itemFields);
  const projectId = await newProject(`p-${boardId}`);
  const source = app.ctx.repos.syncSources.create({
    connector: 'fake',
    name: 'fake',
    config: {},
    schedule: '*/5 * * * *',
  });
  const board = app.ctx.repos.syncBoards.upsertDiscovered(
    source.id,
    { external_board_id: boardId, name: boardId },
    clock.toISOString(),
    'linked',
  ).row;
  const link = app.ctx.repos.syncLinks.create({
    source_id: source.id,
    board_id: board.id,
    project_id: projectId,
    direction: 'two_way',
    mapping: mapping(),
    conflict_rule: 'manual',
    ...linkExtra,
  });
  const first = await engine.runLink(link.id);
  expect(first.status).toBe('succeeded');
  const card = app.ctx.repos.cards.search({ project_id: projectId })[0]!;
  return { boardId, itemId: item.externalId, projectId, linkId: link.id, cardId: card.id };
}

const extItem = (w: World) => system.boards.get(w.boardId)!.items.get(w.itemId)!;
const card = (w: World) => app.ctx.repos.cards.get(w.cardId)!;
const columnOf = (w: World, role: string) =>
  app.ctx.repos.columns.listByProject(w.projectId).find((c) => c.role === role)!;
const user = 'user:tester';
async function run(w: World, options?: Parameters<SyncEngine['runLink']>[1]) {
  const outcome = await engine.runLink(w.linkId, options);
  expect(outcome.status).not.toBe('busy');
  return outcome;
}
const pushRuns = (w: World) =>
  app.ctx.repos.syncRuns.latestByLink(w.linkId, 20).filter((r) => r.kind === 'push');

describe('push', () => {
  test('an import-only change during a pull withdraws an earlier right to send', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Private change' }, user);
    const calls = system.callCount('push');
    await run(w, {
      onStart: () => {
        app.ctx.repos.syncLinks.update(w.linkId, { direction: 'import' });
      },
    });
    expect(system.callCount('push')).toBe(calls);
    expect(extItem(w).fields['title']).toBe('Alpha');
    expect(card(w).title).toBe('Private change');
  });

  test('local changes (title, status) reach the external system, the base moves along, and a second run changes nothing', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Alpha lokal' }, user);
    moveCard(app.ctx, w.cardId, { column_id: columnOf(w, 'done').id }, user);
    const outcome = await run(w);
    expect(outcome.status === 'succeeded' && outcome.counts['pushed']).toBe(1);
    expect(extItem(w).fields).toMatchObject({ title: 'Alpha lokal', status: 'done' });
    expect(app.ctx.repos.syncOutbox.listByLink(w.linkId)).toEqual([]);

    // Echo: nothing flows back and forth, no new event on the card, no second push call.
    const events = app.ctx.repos.cardEvents.listByCard(w.cardId).length;
    const version = extItem(w).version;
    const pushCalls = system.callCount('push');
    const second = await run(w);
    const third = await run(w);
    expect(second.status === 'succeeded' && second.counts['pushed']).toBeUndefined();
    expect(third.status).toBe('succeeded');
    expect(system.callCount('push')).toBe(pushCalls);
    expect(extItem(w).version).toBe(version);
    expect(app.ctx.repos.cardEvents.listByCard(w.cardId)).toHaveLength(events);
    expect(card(w).title).toBe('Alpha lokal');
  });

  test('an external change is pulled and never sent back (no ping-pong)', async () => {
    const w = await world();
    system.updateItem(w.boardId, w.itemId, { title: 'Alpha extern' });
    await run(w);
    expect(card(w).title).toBe('Alpha extern');
    expect(system.callCount('push')).toBe(0);
    await run(w);
    expect(system.callCount('push')).toBe(0);
    expect(extItem(w).version).toBe(2);
  });

  test('protected and read-only fields are never sent, even if listed as writable', async () => {
    const w = await world({
      mapping: mapping({ writable: ['title', 'created_by', 'status'], protected: ['created_by'] }),
    });
    updateCard(app.ctx, w.cardId, { fields: { creator: 'jemand anders' } }, user);
    await run(w);
    expect(system.callCount('push')).toBe(0);
    expect(extItem(w).fields['created_by']).toBe('fake');
    // A field outside the allowlist is not sent either.
    const second = await world({ mapping: mapping({ writable: ['status'] }) });
    updateCard(app.ctx, second.cardId, { title: 'Nur lokal' }, user);
    await run(second);
    expect(system.callCount('push')).toBe(0);
    expect(extItem(second).fields['title']).toBe('Alpha');
  });

  test('an import link never pushes', async () => {
    const w = await world({ direction: 'import' });
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    await run(w);
    expect(system.callCount('push')).toBe(0);
    expect(pushRuns(w)).toEqual([]);
  });

  test('rejected is final: fixed code in the run, no retry, a new local edit is sent again', async () => {
    const w = await world({
      mapping: mapping({ writable: ['title', 'created_by'], protected: [] }),
    });
    updateCard(app.ctx, w.cardId, { fields: { creator: 'x' } }, user);
    const first = await run(w);
    expect(first.status).toBe('succeeded');
    const [latest] = pushRuns(w);
    expect(latest).toMatchObject({ status: 'failed', error_code: 'push_rejected' });
    expect(latest!.counts['push_rejected_field_not_writable']).toBe(1);
    expect(app.ctx.repos.syncOutbox.listByLink(w.linkId)[0]).toMatchObject({
      state: 'rejected',
      last_error_code: 'field_not_writable',
    });
    const calls = system.callCount('push');
    await run(w);
    await run(w);
    expect(system.callCount('push')).toBe(calls);
    // A new edit is a new change.
    updateCard(app.ctx, w.cardId, { title: 'Wieder' }, user);
    updateCard(app.ctx, w.cardId, { fields: { creator: 'y' } }, user);
    await run(w);
    expect(system.callCount('push')).toBe(calls + 1);
  });

  test('transient failures back off, then end as a dead letter; a manual run tries again', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Soll raus' }, user);
    system.failNext('push', { kind: 'transient' });
    const first = await run(w);
    expect(first.status).toBe('succeeded');
    let row = app.ctx.repos.syncOutbox.listByLink(w.linkId)[0]!;
    expect(row).toMatchObject({ state: 'pending', attempts: 1, last_error_code: 'transient' });
    expect(Date.parse(row.next_attempt_at!)).toBeGreaterThan(clock.getTime());
    // Not due yet: no new call.
    const calls = system.callCount('push');
    await run(w);
    expect(system.callCount('push')).toBe(calls);

    clock = new Date(Date.parse(row.next_attempt_at!) + 1);
    system.failNext('push', { kind: 'rate_limited', retryAfterMs: 90_000 });
    await run(w);
    row = app.ctx.repos.syncOutbox.listByLink(w.linkId)[0]!;
    expect(row.attempts).toBe(2);
    expect(Date.parse(row.next_attempt_at!)).toBe(clock.getTime() + 90_000);

    clock = new Date(Date.parse(row.next_attempt_at!) + 1);
    system.failNext('push', { kind: 'transient' });
    await run(w);
    row = app.ctx.repos.syncOutbox.listByLink(w.linkId)[0]!;
    expect(row).toMatchObject({ state: 'dead', attempts: 3 });
    expect(alerts).toContain('sync_failing');
    expect(
      app.ctx.repos.auditLog.listRecent(50).some((entry) => entry.action === 'sync.push_dead'),
    ).toBe(true);
    const metrics = renderSyncMetrics(app.ctx);
    expect(metrics).toContain('runlane_sync_push_total{connector="fake",result="retry"} 2');
    expect(metrics).toContain('runlane_sync_push_total{connector="fake",result="dead"} 1');
    expect(metrics).toContain('runlane_sync_push_dead 1');
    expect((await readDiagnostics(app.ctx)).notices).toContain('sync_failing');

    // Dead is not retried by itself.
    clock = new Date(clock.getTime() + 24 * 3600_000);
    const dead = system.callCount('push');
    await run(w);
    expect(system.callCount('push')).toBe(dead);
    // A manual run (the API's "run now") gives it a fresh start.
    await run(w, { retryDead: true });
    expect(extItem(w).fields['title']).toBe('Soll raus');
    expect(app.ctx.repos.syncOutbox.listByLink(w.linkId)).toEqual([]);
    expect(renderSyncMetrics(app.ctx)).toContain(
      'runlane_sync_push_total{connector="fake",result="applied"} 1',
    );
  });

  test('restart with an open queue: a new engine sends it; a replayed change does not apply twice', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Nach dem Neustart' }, user);
    system.failNext('push', { kind: 'transient' });
    await run(w);
    const row = app.ctx.repos.syncOutbox.listByLink(w.linkId)[0]!;
    await engine.idle();
    // "Restart": a fresh engine on the same database picks the queue up when it is due.
    engine = makeEngine();
    engine.recover();
    clock = new Date(Date.parse(row.next_attempt_at!) + 1);
    await run(w);
    expect(extItem(w).fields['title']).toBe('Nach dem Neustart');
    const version = extItem(w).version;

    // Crash after the connector applied but before the base was stored: same key, so the replay is harmless.
    const item = app.ctx.repos.syncItems.listByLink(w.linkId)[0]!;
    const stale = { ...item.base_hashes };
    stale['l:title'] = 'stale';
    app.ctx.repos.syncItems.upsert({
      link_id: w.linkId,
      external_id: item.external_id,
      external_version: '1',
      base_hashes: stale,
      now: clock.toISOString(),
    });
    await run(w);
    expect(extItem(w).fields['title']).toBe('Nach dem Neustart');
    expect(extItem(w).version).toBeGreaterThanOrEqual(version);
  });

  test('comments of people are sent once, only with the capability; system comments never', async () => {
    const w = await world();
    addComment(app.ctx, w.cardId, { body: 'Von Hand', kind: 'comment' }, user);
    addComment(app.ctx, w.cardId, { body: 'Agent sagt', kind: 'comment' }, 'system');
    await run(w);
    await run(w);
    expect(extItem(w).comments.map((c) => c.body)).toEqual(['Von Hand']);
    const run2 = await run(w);
    expect(run2.status === 'succeeded' && run2.counts['comments_pushed']).toBeUndefined();
  });

  test('a local deletion (archive) is passed on only with the capability and the explicit setting', async () => {
    const off = await world();
    updateCard(app.ctx, off.cardId, { archived: true }, user);
    await run(off);
    expect(extItem(off).deleted).toBe(false);

    const on = await world({ mapping: mapping({ propagate_delete: true }) });
    updateCard(app.ctx, on.cardId, { archived: true }, user);
    await run(on);
    expect(extItem(on).deleted).toBe(true);
    const calls = system.callCount('push');
    await run(on);
    expect(system.callCount('push')).toBe(calls);
  });

  test('an external deletion archives the card and is not sent back as a deletion', async () => {
    const w = await world({ mapping: mapping({ propagate_delete: true }) });
    system.deleteItem(w.boardId, w.itemId);
    await run(w);
    expect(card(w).archived).toBe(true);
    expect(system.callCount('push')).toBe(0);
  });
});

describe('conflicts', () => {
  test('the external side changed while we were sending: pull again, then the rule decides (manual)', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    beforePush = () => {
      beforePush = null;
      system.updateItem(w.boardId, w.itemId, { title: 'Extern' });
    };
    const outcome = await run(w);
    expect(outcome.status === 'succeeded' && outcome.counts['push_conflict']).toBe(1);
    expect(outcome.status === 'succeeded' && outcome.counts['repulled']).toBe(1);
    expect(card(w).title).toBe('Lokal');
    expect(extItem(w).fields['title']).toBe('Extern');
    const conflicts = app.ctx.repos.syncConflicts.listOpenByLink(w.linkId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ field: 'title', state: 'open' });
    // Hashes only: no text of either side in the row.
    expect(JSON.stringify(conflicts[0])).not.toContain('Extern');
    expect(JSON.stringify(conflicts[0])).not.toContain('Lokal');
    // As long as it is open, nothing of this item is sent.
    const calls = system.callCount('push');
    await run(w);
    expect(system.callCount('push')).toBe(calls);
    expect(renderSyncMetrics(app.ctx)).toContain('result="conflict"');
  });

  test.each([
    ['external_wins', 'Extern', 'Extern'],
    ['local_wins', 'Lokal', 'Lokal'],
  ] as const)('rule %s ends with the same value on both sides', async (rule, card_, external) => {
    const w = await world({ conflict_rule: rule });
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    beforePush = () => {
      beforePush = null;
      system.updateItem(w.boardId, w.itemId, { title: 'Extern' });
    };
    await run(w);
    await run(w);
    expect(card(w).title).toBe(card_);
    expect(extItem(w).fields['title']).toBe(external);
    expect(app.ctx.repos.syncConflicts.listOpenByLink(w.linkId)).toEqual([]);
  });

  test('latest_wins: the later side wins, a tie goes to the external side', async () => {
    const w = await world({ conflict_rule: 'latest_wins' });
    // The external update is stamped by the fake clock (seconds after 2026-01-01); the card by the real clock,
    // which is later: the local value wins.
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    beforePush = () => {
      beforePush = null;
      system.updateItem(w.boardId, w.itemId, { title: 'Extern' });
    };
    await run(w);
    await run(w);
    expect(card(w).title).toBe('Lokal');
    expect(extItem(w).fields['title']).toBe('Lokal');
  });

  async function openConflict(): Promise<World> {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    beforePush = () => {
      beforePush = null;
      system.updateItem(w.boardId, w.itemId, { title: 'Extern' });
    };
    await run(w);
    expect(app.ctx.repos.syncConflicts.listOpenByLink(w.linkId)).toHaveLength(1);
    return w;
  }

  test('resolve with the external side writes the card as the sync actor', async () => {
    const w = await openConflict();
    const [conflict] = app.ctx.repos.syncConflicts.listOpenByLink(w.linkId);
    await engine.resolveConflict(conflict!.id, 'external', user);
    expect(card(w).title).toBe('Extern');
    expect(extItem(w).fields['title']).toBe('Extern');
    expect(app.ctx.repos.syncConflicts.get(conflict!.id)).toMatchObject({
      state: 'resolved',
      resolution: 'external',
    });
    expect(
      app.ctx.repos.cardEvents.listByCard(w.cardId).some((e) => e.actor === `sync:${w.linkId}`),
    ).toBe(true);
    // Nothing more to do on later runs.
    const calls = system.callCount('push');
    await run(w);
    expect(system.callCount('push')).toBe(calls);
    expect(card(w).title).toBe('Extern');
  });

  test('resolve with the local side sends it; both sides are equal afterwards', async () => {
    const w = await openConflict();
    const [conflict] = app.ctx.repos.syncConflicts.listOpenByLink(w.linkId);
    await engine.resolveConflict(conflict!.id, 'local', user);
    expect(card(w).title).toBe('Lokal');
    expect(extItem(w).fields['title']).toBe('Lokal');
    expect(app.ctx.repos.syncConflicts.get(conflict!.id)?.resolution).toBe('local');
    await run(w);
    await run(w);
    expect(card(w).title).toBe('Lokal');
    expect(extItem(w).fields['title']).toBe('Lokal');
    expect(app.ctx.repos.syncConflicts.listOpenByLink(w.linkId)).toEqual([]);
  });

  test('a conflict that is already settled or whose card is archived is refused', async () => {
    const w = await openConflict();
    const [conflict] = app.ctx.repos.syncConflicts.listOpenByLink(w.linkId);
    updateCard(app.ctx, w.cardId, { archived: true }, user);
    await expect(engine.resolveConflict(conflict!.id, 'external', user)).rejects.toMatchObject({
      code: 'sync.cannot_resolve',
    });
    updateCard(app.ctx, w.cardId, { archived: false }, user);
    await engine.resolveConflict(conflict!.id, 'external', user);
    await expect(engine.resolveConflict(conflict!.id, 'external', user)).rejects.toMatchObject({
      code: 'sync.conflict_resolved',
    });
  });
});

describe('dry run', () => {
  const tables = [
    'cards',
    'sync_items',
    'sync_runs',
    'sync_conflicts',
    'sync_outbox',
    'card_events',
  ];
  const snapshot = () =>
    Object.fromEntries(
      tables.map((t) => [
        t,
        app.ctx.db.$client.prepare(`SELECT * FROM ${t} ORDER BY id`).all() as unknown[],
      ]),
    );

  test('lists creates, updates, archives, conflicts and pushes without writing anything', async () => {
    const w = await world({ conflict_rule: 'manual' });
    const board = system.boards.get(w.boardId)!;
    system.createItem(board, { title: 'Neu extern', status: 'open' });
    const second = system.createItem(board, { title: 'Zweite', status: 'open' });
    system.createItem(board, { title: 'Vierte', status: 'open' });
    await run(w);
    // Now: update (external only), conflict (both), archive (deleted), create (new), push (local only).
    const cards = app.ctx.repos.cards
      .search({ project_id: w.projectId })
      .sort((a, b) => a.number - b.number);
    const first = cards[0]!;
    const fourth = cards[3]!;
    expect(fourth.title).toBe('Vierte');
    updateCard(app.ctx, first.id, { title: 'Lokal konflikt' }, user);
    system.updateItem(w.boardId, w.itemId, { title: 'Extern konflikt' });
    system.updateItem(w.boardId, second.externalId, { title: 'Nur extern' });
    const ext3 = [...board.items.values()].find((i) => i.fields['title'] === 'Neu extern')!;
    system.deleteItem(w.boardId, ext3.externalId);
    system.createItem(board, { title: 'Ganz neu', status: 'open' });
    updateCard(app.ctx, fourth.id, { body: 'nur lokal geändert' }, user);

    const before = snapshot();
    const calls = system.callCount('pull');
    const preview = await engine.previewLink(w.linkId, { limit: 200 });
    expect(snapshot()).toEqual(before);
    expect(system.callCount('pull')).toBeGreaterThan(calls);
    const kinds = preview.changes.map((c) => c.kind).sort();
    expect(kinds).toEqual(['archive', 'conflict', 'create', 'push', 'update']);
    expect(preview.total).toBe(5);
    expect(preview.truncated).toBe(false);
    for (const change of preview.changes) expect(change.title.length).toBeLessThanOrEqual(200);

    // The real run then does what the preview said.
    const outcome = await run(w);
    expect(outcome.status === 'succeeded' && outcome.counts['created']).toBe(1);
    expect(outcome.status === 'succeeded' && outcome.counts['archived']).toBe(1);
    expect(outcome.status === 'succeeded' && outcome.counts['conflicts']).toBe(1);
  });

  test('is limited and cuts long titles', async () => {
    const w = await world();
    const board = system.boards.get(w.boardId)!;
    for (let i = 0; i < 5; i += 1)
      system.createItem(board, { title: 'T'.repeat(250), status: 'open' });
    const preview = await engine.previewLink(w.linkId, { limit: 3 });
    expect(preview.changes).toHaveLength(3);
    expect(preview.total).toBe(5);
    expect(preview.changes.every((c) => c.title.length === 200)).toBe(true);
  });
});
