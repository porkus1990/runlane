/**
 * Rule `runlane_leads` (the default) with the fake connector: the source changes no existing card, differences
 * become hints, local changes win on the way back.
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
  type ExternalItem,
} from '@runlane/sync-sdk';
import { createCard, moveCard, updateCard } from '../../board/cards.ts';
import { createTestApp, loginOwner } from '../../testing/app.ts';
import { SyncEngine } from './engine.ts';

let app: FastifyInstance;
let system: FakeSystem;
let engine: SyncEngine;
let cookies: Record<string, string>;
/** Runs just before the connector sends a push. */
let beforePush: (() => void) | null;
/** Changes what a pull returns (a source that reads values back differently or lags behind). */
let rewrite: ((item: ExternalItem) => ExternalItem) | null;
let reads: number;

const mapping = (extra: Partial<SyncMapping> = {}): SyncMapping =>
  syncMappingSchema.parse({
    status_field: 'status',
    statuses: [
      { external: 'open', target: { role: 'todo' } },
      { external: 'later', target: { role: 'backlog' } },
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

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  system = new FakeSystem();
  beforePush = null;
  rewrite = null;
  reads = 0;
  // The fake stamps its items around this time; a later clock would hide them behind `since`.
  const clock = new Date(Date.UTC(2026, 0, 1));
  engine = new SyncEngine(app.ctx, {
    now: () => clock,
    resolveConnector: () => ({
      create: (config): Connector => {
        const base = createFakeConnector(system, config);
        return {
          ...base,
          pull: async (input, ctx) => {
            reads += 1;
            const page = await base.pull(input, ctx);
            return { ...page, items: page.items.map((i) => rewrite?.(i) ?? i) };
          },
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
  });
});
afterEach(async () => {
  await engine.idle();
  await app.close();
});

const user = 'user:tester';

async function world(direction: 'import' | 'two_way' = 'two_way', map = mapping()) {
  const [boardId] = system.seedBoards(1) as [string];
  const item = system.createItem(system.boards.get(boardId)!, {
    title: 'Alpha',
    status: 'open',
    text: 'Body',
  });
  const response = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies,
    payload: { slug: `p-${boardId}`, name: boardId },
  });
  const projectId = response.json().project.id as string;
  const source = app.ctx.repos.syncSources.create({ connector: 'fake', name: 'Fake', config: {} });
  const board = app.ctx.repos.syncBoards.upsertDiscovered(
    source.id,
    { external_board_id: boardId, name: boardId },
    new Date().toISOString(),
    'linked',
  ).row;
  const link = () =>
    app.ctx.repos.syncLinks.create({
      source_id: source.id,
      board_id: board.id,
      project_id: projectId,
      direction,
      mapping: map,
    });
  const created = link();
  await engine.runLink(created.id);
  const cardId = app.ctx.repos.cards.search({ project_id: projectId })[0]!.id;
  const w = {
    boardId,
    itemId: item.externalId,
    projectId,
    linkId: created.id,
    cardId,
    link,
    card: () => app.ctx.repos.cards.get(cardId)!,
    ext: () => system.boards.get(boardId)!.items.get(item.externalId)!,
    edit: (fields: Record<string, string>) => system.updateItem(boardId, item.externalId, fields),
    run: async (linkId = created.id) => {
      const outcome = await engine.runLink(linkId);
      expect(outcome.status).toBe('succeeded');
      return outcome.status === 'succeeded' ? outcome.counts : {};
    },
    column: (role: string) =>
      app.ctx.repos.columns.listByProject(projectId).find((c) => c.role === role)!.id,
    hints: () =>
      app.ctx.repos.syncConflicts
        .listOpenByLink(created.id)
        .map((c) => c.field)
        .sort(),
    hintIds: () => app.ctx.repos.syncConflicts.listOpenByLink(created.id).map((c) => c.id),
  };
  return w;
}

describe('the source changes nothing by itself', () => {
  test('a new link uses the rule; title and status become hints and the card stays where it is', async () => {
    const w = await world('import');
    expect(app.ctx.repos.syncLinks.get(w.linkId)!.conflict_rule).toBe('runlane_leads');
    const column = w.card().column_id;
    w.edit({ title: 'Neu', status: 'done' });
    const counts = await w.run();
    expect(counts['conflicts']).toBe(2);
    expect(w.card()).toMatchObject({ title: 'Alpha', column_id: column, archived: false });
    expect(w.hints()).toEqual(['status', 'title']);
    // A further change refreshes the open hint, the same state adds nothing.
    w.edit({ title: 'Noch neuer' });
    await w.run();
    await w.run();
    expect(app.ctx.repos.syncConflicts.list()).toHaveLength(2);
  });

  test('origin data follows silently, unless it was changed locally', async () => {
    const w = await world('import');
    w.edit({ created_by: 'bot' });
    await w.run();
    expect(w.card().fields['creator']).toBe('bot');
    updateCard(app.ctx, w.cardId, { fields: { creator: 'mine' } }, user);
    w.edit({ created_by: 'other' });
    await w.run();
    expect(w.card().fields['creator']).toBe('mine');
    expect(w.hints()).toEqual([]);
  });

  test('a hint closes by itself once both sides are equal', async () => {
    const w = await world('import');
    w.edit({ title: 'Neu' });
    await w.run();
    updateCard(app.ctx, w.cardId, { title: 'Neu' }, user);
    await w.run();
    expect(w.hints()).toEqual([]);
  });

  test('dismissed: closed, nothing sent, never reported again for the same state', async () => {
    const w = await world();
    w.edit({ title: 'Neu' });
    await w.run();
    const pushes = system.callCount('push');
    await expect(
      engine.resolveHints(w.projectId, w.cardId, w.hintIds(), 'local', user),
    ).resolves.toEqual({ resolved: 1 });
    await w.run();
    expect(w.hints()).toEqual([]);
    expect(system.callCount('push')).toBe(pushes);
    expect(w.card().title).toBe('Alpha');
    expect(w.ext().fields['title']).toBe('Neu');
  });

  test('a manual-rule conflict dismissed the same way sends nothing either', async () => {
    const w = await world();
    app.ctx.repos.syncLinks.update(w.linkId, { conflict_rule: 'manual' });
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    w.edit({ title: 'Extern' });
    await w.run();
    await engine.resolveHints(w.projectId, w.cardId, w.hintIds(), 'local', user);
    await w.run();
    expect(w.hints()).toEqual([]);
    expect(w.ext().fields['title']).toBe('Extern');
    expect(w.card().title).toBe('Lokal');
  });
});

describe('hints', () => {
  test('values are read once; taking over writes all fields and starts nothing', async () => {
    const w = await world();
    w.edit({ title: 'Neu', text: 'Anders', status: 'done' });
    await w.run();
    const before = reads;
    const shown = await engine.cardHints(w.projectId, w.cardId);
    expect(reads).toBe(before + 1);
    expect(shown.source).toMatchObject({ name: 'Fake' });
    const byField = Object.fromEntries(shown.hints.map((h) => [h.field, h]));
    expect(byField['title']).toMatchObject({ local: 'Alpha', external: 'Neu' });
    expect(byField['status']!.external).toBe(app.ctx.repos.columns.get(w.column('done'))!.name);
    const result = await engine.resolveHints(
      w.projectId,
      w.cardId,
      shown.hints.map((h) => h.id),
      'external',
      user,
    );
    expect(result).toEqual({ resolved: 3 });
    expect(w.card()).toMatchObject({ title: 'Neu', body: 'Anders', column_id: w.column('done') });
    expect(app.ctx.repos.jobs.list().filter((j) => j.type !== 'sync.run')).toEqual([]);
    const pushes = system.callCount('push');
    await w.run();
    expect(w.hints()).toEqual([]);
    expect(system.callCount('push')).toBe(pushes);
  });

  test('unknown or settled ids change nothing', async () => {
    const w = await world();
    w.edit({ title: 'Neu' });
    await w.run();
    await expect(
      engine.resolveHints(w.projectId, w.cardId, [...w.hintIds(), 'nope'], 'external', user),
    ).rejects.toMatchObject({ code: 'sync.conflict_resolved' });
    expect(w.hints()).toEqual(['title']);
    expect(w.card().title).toBe('Alpha');
  });
});

describe('an item that disappears', () => {
  test('one hint however often it is reported, the card stays, nothing is sent to it', async () => {
    const w = await world();
    system.deleteItem(w.boardId, w.itemId);
    await w.run();
    await w.run();
    expect(w.card().archived).toBe(false);
    expect(w.hints()).toEqual(['deleted']);
    await engine.resolveHints(w.projectId, w.cardId, w.hintIds(), 'local', user);
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    const pushes = system.callCount('push');
    await w.run();
    expect(w.hints()).toEqual([]);
    expect(system.callCount('push')).toBe(pushes);
  });

  test('it shows up again: the hint closes', async () => {
    const w = await world();
    system.deleteItem(w.boardId, w.itemId);
    await w.run();
    w.ext().deleted = false;
    await w.run();
    expect(w.hints()).toEqual([]);
  });

  test.each(['card hints', 'old conflict route'])('taking it over archives (%s)', async (way) => {
    const w = await world();
    system.deleteItem(w.boardId, w.itemId);
    await w.run();
    const [id] = w.hintIds() as [string];
    await expect(engine.conflictValues(id)).resolves.toMatchObject({
      local: null,
      external: null,
      external_error: null,
    });
    if (way === 'card hints') {
      await engine.resolveHints(w.projectId, w.cardId, [id], 'external', user);
    } else await engine.resolveConflict(id, 'external', user);
    expect(w.card().archived).toBe(true);
    const pushes = system.callCount('push');
    await w.run();
    expect(system.callCount('push')).toBe(pushes);
  });
});

describe('the way back', () => {
  test('changed on both sides: the card value ends up in the source', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    w.edit({ title: 'Extern' });
    await w.run();
    expect(w.card().title).toBe('Lokal');
    expect(w.ext().fields['title']).toBe('Lokal');
    expect(w.hints()).toEqual([]);
  });

  test('the source moves on while we send: read again, then the card value wins', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    beforePush = () => {
      beforePush = null;
      w.edit({ title: 'Extern' });
    };
    const counts = await w.run();
    expect(counts['repulled']).toBe(1);
    expect(w.ext().fields['title']).toBe('Lokal');
    expect(w.card().title).toBe('Lokal');
  });

  test('an open hint does not hold other changes back and is settled by a local edit of its field', async () => {
    const w = await world();
    w.edit({ title: 'Extern' });
    await w.run();
    updateCard(app.ctx, w.cardId, { body: 'Lokal' }, user);
    await w.run();
    expect(w.ext().fields).toMatchObject({ title: 'Extern', text: 'Lokal' });
    expect(w.hints()).toEqual(['title']);
    updateCard(app.ctx, w.cardId, { title: 'Meins' }, user);
    await w.run();
    expect(w.ext().fields['title']).toBe('Meins');
    expect(w.hints()).toEqual([]);
  });

  test('a source that reads the written status back differently raises no hint', async () => {
    const w = await world();
    moveCard(app.ctx, w.cardId, { column_id: w.column('done') }, user);
    rewrite = (item) =>
      item.fields['status'] === 'done'
        ? { ...item, fields: { ...item.fields, status: 'later' } }
        : item;
    await w.run();
    await w.run();
    await w.run();
    expect(w.hints()).toEqual([]);
    expect(w.card().column_id).toBe(w.column('done'));
  });

  test('a source that does not show the change yet raises no hint', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    const stale = { ...w.ext(), fields: { ...w.ext().fields } };
    await w.run();
    rewrite = (item) => ({ ...item, version: String(stale.version), fields: stale.fields });
    await w.run();
    await w.run();
    expect(w.hints()).toEqual([]);
    expect(w.card().title).toBe('Lokal');
    rewrite = null;
    await w.run();
    expect(w.hints()).toEqual([]);
  });

  test('a status the source does not know is counted, not an error', async () => {
    const w = await world();
    moveCard(app.ctx, w.cardId, { column_id: w.column('review') }, user);
    const counts = await w.run();
    expect(counts['unmapped_status']).toBeGreaterThan(0);
    expect(w.ext().fields['status']).toBe('open');
  });
});

describe('linking a board again', () => {
  test('known cards are taken up again, archived ones stay away', async () => {
    const w = await world();
    system.createItem(system.boards.get(w.boardId)!, { title: 'Beta', status: 'open', text: '' });
    await w.run();
    updateCard(app.ctx, w.cardId, { archived: true }, user);
    createCard(
      app.ctx,
      app.ctx.repos.projects.get(w.projectId)!,
      { column_id: w.column('todo'), title: 'Eigene' },
      user,
    );
    app.ctx.repos.syncLinks.delete(w.linkId);
    const again = w.link();
    w.edit({ title: 'Alpha neu' });
    const preview = await engine.previewLink(again.id, { limit: 10 });
    expect(preview.changes.filter((c) => c.kind === 'create')).toEqual([]);
    const counts = await w.run(again.id);
    expect(counts['created']).toBeUndefined();
    expect(counts['adopted']).toBe(1);
    expect(counts['skipped_archived']).toBe(1);
    await w.run(again.id);
    expect(app.ctx.repos.cards.listByProject(w.projectId, { archived: false })).toHaveLength(2);
    expect(w.card()).toMatchObject({ archived: true, title: 'Alpha' });
    expect(w.ext().fields['title']).toBe('Alpha neu');
  });
});

describe('a newly discovered board', () => {
  test.each([
    ['two_way', 'two_way'],
    ['import', 'import'],
  ] as const)('follows the direction of the existing links (%s)', async (direction, expected) => {
    const w = await world(direction);
    const sourceId = app.ctx.repos.syncLinks.get(w.linkId)!.source_id;
    app.ctx.repos.syncSources.update(sourceId, { new_boards: 'auto_create' });
    const [added] = system.seedBoards(1) as [string];
    await engine.runDiscovery(sourceId);
    const link = app.ctx.repos.syncLinks
      .listBySource(sourceId)
      .find((l) => app.ctx.repos.syncBoards.get(l.board_id)!.external_board_id === added)!;
    expect(link).toMatchObject({ direction: expected, conflict_rule: 'runlane_leads' });
  });
});
