/**
 * Rule `runlane_leads` (the default) with the fake connector: the source changes no existing card, differences
 * become hints, local changes win on the way back.
 */
import type { FastifyInstance } from 'fastify';
import { sourceGuard } from '../../automation/sources.ts';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { SyncMapping } from '@runlane/shared';
import { syncMappingSchema } from '@runlane/shared';
import {
  createFakeConnector,
  FakeSystem,
  type Change,
  type ChangeResult,
  type Connector,
  type ConnectorContext,
  type ExternalItem,
  type PullPage,
} from '@runlane/sync-sdk';
import { createCard, moveCard, updateCard } from '../../board/cards.ts';
import { createTestApp, loginOwner } from '../../testing/app.ts';
import { SyncEngine } from './engine.ts';
import { backfillOrigins, originKey } from './origin.ts';
import { cardsFromBoard } from './pull.ts';

let app: FastifyInstance;
let system: FakeSystem;
let engine: SyncEngine;
let cookies: Record<string, string>;
/** Runs just before the connector sends a push. */
let beforePush: (() => void) | null;
/** Changes what a pull returns (a source that reads values back differently or lags behind). */
let rewrite: ((item: ExternalItem) => ExternalItem) | null;
let reads: number;
/** Changes a whole page of a pull, runs while one is read, answers a push instead of the source. */
let page: ((page: PullPage) => PullPage) | null;
let duringPull: (() => void) | null;
let answerPush: ((changes: Change[]) => ChangeResult[]) | null;
let sent: number;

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
  page = null;
  duringPull = null;
  answerPush = null;
  sent = 0;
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
            duringPull?.();
            const found = await base.pull(input, ctx);
            const changed = { ...found, items: found.items.map((i) => rewrite?.(i) ?? i) };
            return page?.(changed) ?? changed;
          },
          push: async (input, ctx) => {
            beforePush?.();
            sent += 1;
            return answerPush?.(input.changes) ?? base.push!(input, ctx);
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
    /** Settles hints the way the dialog does: with what it showed when it was opened. */
    decide: async (choice: 'external' | 'local') => {
      const { hints } = await engine.cardHints(projectId, cardId);
      return engine.resolveHints(projectId, cardId, hints, choice, user);
    },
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

  test('changed source input blocks the next assignment until the discrepancy is settled', async () => {
    const w = await world('import');
    expect(sourceGuard(app.ctx, w.card())).toBe(true);
    w.edit({ title: 'Different instructions' });
    await w.run();
    await w.run();
    expect(w.hints()).toEqual(['title']);
    expect(sourceGuard(app.ctx, w.card())).toBe(false);
    await w.decide('local');
    expect(w.card().title).toBe('Alpha');
    expect(sourceGuard(app.ctx, w.card())).toBe(true);
    expect(app.ctx.repos.runs.list()).toHaveLength(0);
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
    await expect(w.decide('local')).resolves.toEqual({ resolved: 1 });
    await w.run();
    expect(w.hints()).toEqual([]);
    expect(system.callCount('push')).toBe(pushes);
    expect(w.card().title).toBe('Alpha');
    expect(w.ext().fields['title']).toBe('Neu');
  });

  test('a manual-rule conflict dismissed the same way sends the card value', async () => {
    const w = await world();
    app.ctx.repos.syncLinks.update(w.linkId, { conflict_rule: 'manual' });
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    w.edit({ title: 'Extern' });
    await w.run();
    await w.decide('local');
    await w.run();
    expect(w.hints()).toEqual([]);
    expect(w.ext().fields['title']).toBe('Lokal');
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
    const result = await engine.resolveHints(w.projectId, w.cardId, shown.hints, 'external', user);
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
    const { hints } = await engine.cardHints(w.projectId, w.cardId);
    const unknown = [...hints, { id: 'nope', seen: 'x' }];
    await expect(
      engine.resolveHints(w.projectId, w.cardId, unknown, 'external', user),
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
    await w.decide('local');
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
      await w.decide('external');
    } else await engine.resolveConflict(id, 'external', user);
    expect(w.card().archived).toBe(true);
    const pushes = system.callCount('push');
    await w.run();
    expect(system.callCount('push')).toBe(pushes);
  });
});

describe('the way back', () => {
  test('changed on both sides: a hint, the field is not sent until someone decides (2)', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Lokal', body: 'Auch lokal' }, user);
    w.edit({ title: 'Extern' });
    await w.run();
    await w.run();
    expect(w.card().title).toBe('Lokal');
    expect(w.ext().fields).toMatchObject({ title: 'Extern', text: 'Auch lokal' });
    expect(w.hints()).toEqual(['title']);
    const preview = await engine.previewLink(w.linkId, { limit: 10 });
    expect(preview.changes.filter((c) => c.kind === 'push')).toEqual([]);
    const { hints } = await engine.cardHints(w.projectId, w.cardId);
    expect(hints).toMatchObject([{ field: 'title', local_changed: true }]);
    await w.decide('local');
    await w.run();
    expect(w.ext().fields['title']).toBe('Lokal');
    expect(w.hints()).toEqual([]);
  });

  test('changed on both sides and taken over: the source value wins (2)', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    w.edit({ title: 'Extern' });
    await w.run();
    await w.decide('external');
    await w.run();
    expect(w.card().title).toBe('Extern');
    expect(w.ext().fields['title']).toBe('Extern');
  });

  const comments = (cardId: string) =>
    app.ctx.repos.cardComments.listByCard(cardId).map((c) => c.body);

  test('status changed on both sides: Runlane wins and the card names the replaced status (2)', async () => {
    const w = await world();
    moveCard(app.ctx, w.cardId, { column_id: w.column('done') }, user);
    w.edit({ status: 'later' });
    await w.run();
    expect(w.ext().fields['status']).toBe('done');
    expect(w.hints()).toEqual([]);
    const backlog = app.ctx.repos.columns.get(w.column('backlog'))!.name;
    expect(comments(w.cardId).join()).toContain(backlog);
  });

  test('keeping a status hint does not swallow the move made since (1)', async () => {
    const w = await world();
    w.edit({ status: 'later' });
    await w.run();
    moveCard(app.ctx, w.cardId, { column_id: w.column('done') }, user);
    await w.decide('local');
    await w.run();
    expect(w.ext().fields['status']).toBe('done');
  });

  test('keeping a title hint sends the title typed since (1)', async () => {
    const w = await world();
    w.edit({ title: 'Quelle' });
    await w.run();
    updateCard(app.ctx, w.cardId, { title: 'Meiner' }, user);
    await w.decide('local');
    await w.run();
    expect(w.ext().fields['title']).toBe('Meiner');
  });

  test('the source moves on while we send: read again, then a hint', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    beforePush = () => {
      beforePush = null;
      w.edit({ title: 'Extern' });
    };
    const counts = await w.run();
    expect(counts['repulled']).toBe(1);
    expect(w.ext().fields['title']).toBe('Extern');
    expect(w.card().title).toBe('Lokal');
    expect(w.hints()).toEqual(['title']);
  });

  test('an open hint holds back its field only, also when that is edited later (2)', async () => {
    const w = await world();
    w.edit({ title: 'Extern' });
    await w.run();
    updateCard(app.ctx, w.cardId, { body: 'Lokal' }, user);
    await w.run();
    expect(w.ext().fields).toMatchObject({ title: 'Extern', text: 'Lokal' });
    expect(w.hints()).toEqual(['title']);
    updateCard(app.ctx, w.cardId, { title: 'Meins' }, user);
    await w.run();
    expect(w.ext().fields['title']).toBe('Extern');
    expect(w.hints()).toEqual(['title']);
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

describe('what did not reach the source is visible at the card (5)', () => {
  test('a column without an external status', async () => {
    const w = await world();
    moveCard(app.ctx, w.cardId, { column_id: w.column('review') }, user);
    await w.run();
    const shown = await engine.cardHints(w.projectId, w.cardId);
    expect(shown.unsent).toEqual([
      { field: 'status', reason: 'unknown_status', url: null, link_id: w.linkId },
    ]);
    expect(app.ctx.repos.syncItems.attentionByProject(w.projectId)).toEqual([
      { card_id: w.cardId, hints: 0, unsent: 1 },
    ]);
    moveCard(app.ctx, w.cardId, { column_id: w.column('todo') }, user);
    await w.run();
    expect((await engine.cardHints(w.projectId, w.cardId)).unsent).toEqual([]);
  });

  test('a field the connector leaves out is not counted as pushed', async () => {
    const w = await world();
    answerPush = (changes) =>
      changes.map((c) => ({
        status: 'applied',
        idempotencyKey: c.idempotencyKey,
        externalId: c.externalId!,
        version: c.baseVersion!,
        skipped: Object.keys(c.fields),
      }));
    moveCard(app.ctx, w.cardId, { column_id: w.column('done') }, user);
    const counts = await w.run();
    expect(counts['pushed']).toBeUndefined();
    await w.run();
    expect((await engine.cardHints(w.projectId, w.cardId)).unsent).toMatchObject([
      { field: 'status', reason: 'unknown_status' },
    ]);
  });
});

describe('back to an earlier column (6)', () => {
  test('sends the status the source had there, not the first one mapped to it', async () => {
    const map = mapping({
      statuses: [
        { external: 'spaeter', target: { role: 'todo' } },
        { external: 'open', target: { role: 'todo' } },
        { external: 'done', target: { role: 'done' } },
      ],
    });
    const w = await world('two_way', map);
    moveCard(app.ctx, w.cardId, { column_id: w.column('done') }, user);
    await w.run();
    moveCard(app.ctx, w.cardId, { column_id: w.column('todo') }, user);
    await w.run();
    expect(w.ext().fields['status']).toBe('open');
  });
});

describe('a missing source base (7)', () => {
  test('is set silently instead of raising a hint', async () => {
    const w = await world('import');
    const [item] = app.ctx.repos.syncItems.listByCard(w.cardId);
    const hashes = { ...item!.base_hashes };
    delete hashes['e:text'];
    app.ctx.repos.syncItems.upsert({
      link_id: item!.link_id,
      external_id: item!.external_id,
      base_hashes: hashes,
      now: new Date().toISOString(),
    });
    w.edit({ text: 'Neu zusammengesetzt' });
    await w.run();
    expect(w.hints()).toEqual([]);
    expect(w.card().body).toBe('Body');
    w.edit({ text: 'Wirklich geaendert' });
    await w.run();
    expect(w.hints()).toEqual(['text']);
  });
});

describe('the same board from a source set up again (8)', () => {
  /** A source set up anew for the same board, linked to the same project. */
  const linkAnew = (w: Awaited<ReturnType<typeof world>>, connector = 'fake', config = {}) => {
    const source = app.ctx.repos.syncSources.create({ connector, name: 'F', config });
    const board = app.ctx.repos.syncBoards.upsertDiscovered(
      source.id,
      { external_board_id: w.boardId, name: 'x' },
      new Date().toISOString(),
      'linked',
    ).row;
    const link = app.ctx.repos.syncLinks.create({
      source_id: source.id,
      board_id: board.id,
      project_id: w.projectId,
      direction: 'import',
      mapping: mapping(),
    });
    return { source, link };
  };

  test('the key names what tells source systems apart', () => {
    const files = (branch?: string, name = 'boards') => ({
      id: 's1',
      connector: 'git-files',
      config: {
        repository: { provider: 'github', owner: 'acme', name },
        ...(branch ? { branch } : {}),
      },
    });
    expect(originKey(files(), 'b')).toBe(originKey({ ...files('main'), id: 's2' }, 'b'));
    expect(originKey(files(), 'b')).not.toBe(originKey(files('dev'), 'b'));
    expect(originKey(files(), 'b')).not.toBe(originKey(files('main', 'other'), 'b'));
    const issues = (base_url: string) => ({
      id: 's1',
      connector: 'git-issues',
      config: { provider: 'gitea', base_url },
    });
    expect(originKey(issues('https://a.example.test'), 'o/r')).not.toBe(
      originKey(issues('https://b.example.test'), 'o/r'),
    );
    const other = { id: 's1', connector: 'fake', config: {} };
    expect(originKey(other, 'b')).not.toBe(originKey({ ...other, id: 's2' }, 'b'));
  });

  test('a card from before the key, its source gone: connector, board and ID find it', async () => {
    const w = await world('import');
    updateCard(app.ctx, w.cardId, { archived: true }, user);
    const { origin, ...ref } = w.card().external_ref!;
    expect(origin).toBeDefined();
    app.ctx.repos.cards.update(w.cardId, { external_ref: ref });
    app.ctx.repos.syncSources.delete(app.ctx.repos.syncLinks.get(w.linkId)!.source_id);
    const counts = await w.run(linkAnew(w).link.id);
    expect(counts['created']).toBeUndefined();
  });

  test('a card another link still looks after is not taken away', async () => {
    const w = await world('import');
    const first = w.card().external_ref!;
    const source = app.ctx.repos.syncSources.get(app.ctx.repos.syncLinks.get(w.linkId)!.source_id)!;
    const { link } = linkAnew(w);
    // Same key on purpose: only the existing link protects the card.
    app.ctx.repos.cards.update(w.cardId, {
      external_ref: { ...first, source_id: link.source_id },
    });
    const counts = await w.run(link.id);
    expect(counts['created']).toBe(1);
    expect(app.ctx.repos.syncItems.listByCard(w.cardId)).toHaveLength(1);
    expect(source.id).not.toBe(link.source_id);
  });

  test('older cards get their origin key at start, without counting as changed', async () => {
    const w = await world('import');
    const { origin, ...ref } = w.card().external_ref!;
    app.ctx.repos.cards.update(w.cardId, { external_ref: ref });
    const stamp = w.card().updated_at;
    expect(backfillOrigins(app.ctx)).toBe(1);
    expect(w.card().external_ref!['origin']).toBe(origin);
    expect(w.card().updated_at).toBe(stamp);
  });

  test('cards of the former Cockpit import of the same board are found', async () => {
    const w = await world('import');
    const project = app.ctx.repos.projects.get(w.projectId)!;
    const card = createCard(app.ctx, project, { column_id: w.column('todo'), title: 'Alt' }, user);
    app.ctx.repos.cards.update(card.id, {
      external_ref: { provider: 'cockpit', type: 'board-card', id: 'demo/7' },
    });
    const source = app.ctx.repos.syncSources.create({
      connector: 'git-files',
      name: 'Files',
      config: {},
    });
    const link = app.ctx.repos.syncLinks.get(w.linkId)!;
    expect(cardsFromBoard(app.ctx, link, source.id, 'board/projects/demo.json').get('7')).toBe(
      card.id,
    );
  });
});

describe('a complete listing (9)', () => {
  test('a known item that is no longer listed is reported as deleted', async () => {
    const w = await world('import');
    system.createItem(system.boards.get(w.boardId)!, { title: 'Beta', status: 'open', text: '' });
    await w.run();
    page = (p) => ({ ...p, items: p.items.filter((i) => i.externalId !== w.itemId) });
    await w.run();
    expect(w.hints()).toEqual([]);
    page = (p) => ({
      ...p,
      items: p.items.filter((i) => i.externalId !== w.itemId),
      complete: true,
    });
    await w.run();
    await w.run();
    expect(w.hints()).toEqual(['deleted']);
  });
});

describe('taking over never starts a run (10)', () => {
  const runColumn = (w: Awaited<ReturnType<typeof world>>) => {
    const running = w.column('running');
    app.ctx.repos.columns.update(running, { trigger: { on_enter: 'start_run' } });
    return running;
  };
  const pending = () => app.ctx.repos.jobs.listByType('card.entered');
  const comments = (cardId: string) =>
    app.ctx.repos.cardComments.listByCard(cardId).map((c) => c.body);

  test('a waiting start of the card is withdrawn when foreign text is taken over', async () => {
    const w = await world('import');
    const project = app.ctx.repos.projects.get(w.projectId)!;
    const first = createCard(
      app.ctx,
      project,
      { column_id: w.column('todo'), title: 'Vorgaenger' },
      user,
    );
    updateCard(app.ctx, w.cardId, { depends_on: [first.id] }, user);
    moveCard(app.ctx, w.cardId, { column_id: runColumn(w) }, user);
    await expect.poll(() => pending().length).toBe(1);
    w.edit({ text: 'fremder Text' });
    await w.run();
    await w.decide('external');
    expect(pending()).toEqual([]);
    expect(comments(w.cardId).join()).toContain('zurückgenommen');
  });

  test('taking over "done" does not start the cards waiting for it', async () => {
    const w = await world('import');
    const project = app.ctx.repos.projects.get(w.projectId)!;
    const follow = createCard(
      app.ctx,
      project,
      { column_id: w.column('todo'), title: 'Folge', body: 'b' },
      user,
    );
    updateCard(app.ctx, follow.id, { depends_on: [w.cardId], kind: 'action' }, user);
    moveCard(app.ctx, follow.id, { column_id: runColumn(w) }, user);
    await expect.poll(() => pending().length).toBe(1);
    w.edit({ status: 'done' });
    await w.run();
    await w.decide('external');
    await new Promise((r) => setTimeout(r, 20));
    expect(app.ctx.repos.runs.list()).toEqual([]);
    expect(pending()).toEqual([]);
    expect(comments(follow.id).join()).toContain('startet kein Lauf');
  });
});

describe('an open conflict of the former rule (11)', () => {
  test('stays a hint and nothing is overwritten by the upgrade', async () => {
    const w = await world();
    app.ctx.repos.syncLinks.update(w.linkId, { conflict_rule: 'manual' });
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    w.edit({ title: 'Quelle neu' });
    await w.run();
    app.ctx.repos.syncLinks.update(w.linkId, { conflict_rule: 'runlane_leads' });
    await w.run();
    expect(w.hints()).toEqual(['title']);
    expect(w.ext().fields['title']).toBe('Quelle neu');
  });
});

describe('a change under review (12)', () => {
  const url = 'https://git.example.test/pr/1';
  // Pull request mode: the push is accepted, the source still shows the old value.
  const accept: NonNullable<typeof answerPush> = (changes) =>
    changes.map((c) => ({
      status: 'applied',
      idempotencyKey: c.idempotencyKey,
      externalId: c.externalId!,
      version: c.baseVersion!,
    }));
  const review = (state: 'open' | 'closed') => (p: PullPage) => ({
    ...p,
    items: p.items.map((i) => ({ ...i, review: { state, url } })),
  });

  test('waiting, then closed without merge; only a new local change sends again', async () => {
    const w = await world();
    answerPush = accept;
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    await w.run();
    page = review('open');
    await w.run();
    expect((await engine.cardHints(w.projectId, w.cardId)).unsent).toEqual([
      { field: 'title', reason: 'waiting_review', url, link_id: w.linkId },
    ]);
    const pushes = () => sent;
    const before = pushes();
    page = review('closed');
    await w.run();
    await w.run();
    expect((await engine.cardHints(w.projectId, w.cardId)).unsent).toEqual([
      { field: 'title', reason: 'review_rejected', url, link_id: w.linkId },
    ]);
    expect(w.hints()).toEqual([]);
    expect(pushes()).toBe(before);
    page = null;
    updateCard(app.ctx, w.cardId, { title: 'Neuer Versuch' }, user);
    await w.run();
    expect(pushes()).toBe(before + 1);
  });

  test('merged: the mark goes away', async () => {
    const w = await world();
    answerPush = accept;
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    await w.run();
    page = review('open');
    await w.run();
    page = null;
    w.edit({ title: 'Lokal' });
    await w.run();
    expect((await engine.cardHints(w.projectId, w.cardId)).unsent).toEqual([]);
    expect(w.hints()).toEqual([]);
  });
});

describe('edited between showing and taking over (16)', () => {
  const stale = { code: 'sync.hint_stale', statusCode: 409 };

  test('after the hint was shown', async () => {
    const w = await world();
    w.edit({ text: 'Quelltext' });
    await w.run();
    const { hints } = await engine.cardHints(w.projectId, w.cardId);
    updateCard(app.ctx, w.cardId, { body: 'inzwischen getippt' }, user);
    await expect(
      engine.resolveHints(w.projectId, w.cardId, hints, 'external', user),
    ).rejects.toMatchObject(stale);
    expect(w.card().body).toBe('inzwischen getippt');
    expect(w.hints()).toEqual(['text']);
    await w.decide('external');
    expect(w.card().body).toBe('Quelltext');
  });

  test.each(['card hints', 'old conflict route'])('while the source is read (%s)', async (way) => {
    const w = await world();
    w.edit({ text: 'Quelltext' });
    await w.run();
    const { hints } = await engine.cardHints(w.projectId, w.cardId);
    const [id] = w.hintIds() as [string];
    duringPull = () => {
      duringPull = null;
      updateCard(app.ctx, w.cardId, { body: 'gerade eben getippt' }, user);
    };
    const resolving =
      way === 'card hints'
        ? engine.resolveHints(w.projectId, w.cardId, hints, 'external', user)
        : engine.resolveConflict(id, 'external', user);
    await expect(resolving).rejects.toMatchObject(stale);
    expect(w.card().body).toBe('gerade eben getippt');
  });
});

describe('a link that only reads says so (N1)', () => {
  test('a local change of a writable field is shown, and not counted', async () => {
    const w = await world('import');
    updateCard(app.ctx, w.cardId, { title: 'Lokal', priority: 'hoch' }, user);
    moveCard(app.ctx, w.cardId, { column_id: w.column('done') }, user);
    await w.run();
    const { unsent } = await engine.cardHints(w.projectId, w.cardId);
    expect(unsent).toEqual([
      { field: 'title', reason: 'import_only', url: null, link_id: w.linkId },
      { field: 'status', reason: 'import_only', url: null, link_id: w.linkId },
    ]);
    expect(app.ctx.repos.syncItems.attentionByProject(w.projectId)).toEqual([]);
  });
});

describe('a deletion that is passed on (N4)', () => {
  test('goes through although the source changed in the meantime', async () => {
    const w = await world('two_way', mapping({ propagate_delete: true }));
    updateCard(app.ctx, w.cardId, { archived: true }, user);
    beforePush = () => {
      beforePush = null;
      w.edit({ title: 'Inzwischen anders' });
    };
    await w.run();
    await w.run();
    expect(w.ext().deleted).toBe(true);
  });
});

describe('the values a person saw (N7)', () => {
  test.each(['external', 'local'] as const)(
    'the source changed since the hint was shown: nothing happens (%s)',
    async (choice) => {
      const w = await world();
      w.edit({ text: 'gesehen' });
      await w.run();
      const { hints } = await engine.cardHints(w.projectId, w.cardId);
      w.edit({ text: 'nie gesehen' });
      await expect(
        engine.resolveHints(w.projectId, w.cardId, hints, choice, user),
      ).rejects.toMatchObject({ code: 'sync.hint_stale' });
      expect(w.card().body).toBe('Body');
      expect(w.hints()).toEqual(['text']);
    },
  );

  test('reading the hints writes nothing', async () => {
    const w = await world();
    w.edit({ text: 'Quelltext' });
    await w.run();
    updateCard(app.ctx, w.cardId, { body: 'neu' }, user);
    const before = app.ctx.repos.syncConflicts.list();
    await engine.cardHints(w.projectId, w.cardId);
    expect(app.ctx.repos.syncConflicts.list()).toEqual(before);
  });
});

describe('a complete listing with unreadable entries (N9)', () => {
  test('still reports what is gone, but not what could not be read', async () => {
    const w = await world('import');
    system.createItem(system.boards.get(w.boardId)!, { title: 'Beta', status: 'open', text: '' });
    await w.run();
    page = (p) => ({ ...p, items: [], complete: true, skipped: 2, unreadable: [w.itemId] });
    await w.run();
    const hinted = app.ctx.repos.syncConflicts.list().map((c) => c.item_id);
    expect(hinted).toHaveLength(1);
    expect(hinted).not.toContain(app.ctx.repos.syncItems.listByCard(w.cardId)[0]!.id);
  });
});

describe('after the upgrade, without a source base for the text (N10)', () => {
  const forget = (cardId: string) => {
    const [item] = app.ctx.repos.syncItems.listByCard(cardId);
    const hashes = { ...item!.base_hashes };
    delete hashes['e:text'];
    app.ctx.repos.syncItems.upsert({
      link_id: item!.link_id,
      external_id: item!.external_id,
      external_version: 'x:upgrade',
      base_hashes: hashes,
      now: new Date().toISOString(),
    });
  };

  test('a text changed here and different there is a hint and is not sent', async () => {
    const w = await world();
    updateCard(app.ctx, w.cardId, { body: 'hier geaendert' }, user);
    forget(w.cardId);
    await w.run();
    expect(w.hints()).toEqual(['text']);
    expect(w.ext().fields['text']).toBe('Body');
  });
});

describe('what takes back a waiting start (N11)', () => {
  test('not the labels or the priority of the source', async () => {
    const map = mapping({
      fields: [
        { external: 'title', target: { field: 'title' } },
        { external: 'text', target: { field: 'text' } },
        { external: 'prio', target: { field: 'priority' } },
      ],
    });
    const w = await world('import', map);
    app.ctx.repos.jobs.create({
      type: 'card.entered',
      run_at: new Date(Date.UTC(2030, 0, 1)).toISOString(),
      payload: { card_id: w.cardId, column_id: w.column('running'), actor: user },
    });
    w.edit({ prio: 'hoch' });
    await w.run();
    await w.decide('external');
    expect(w.card().priority).toBe('hoch');
    expect(app.ctx.repos.jobs.listByType('card.entered')).toHaveLength(1);
  });
});

describe('changes of a card whose item is gone (N12)', () => {
  test('are listed as not reported until the item is back', async () => {
    const w = await world();
    system.deleteItem(w.boardId, w.itemId);
    await w.run();
    updateCard(app.ctx, w.cardId, { title: 'Lokal' }, user);
    await w.run();
    expect((await engine.cardHints(w.projectId, w.cardId)).unsent).toMatchObject([
      { field: 'title', reason: 'gone' },
    ]);
    expect(app.ctx.repos.syncItems.attentionByProject(w.projectId)).toMatchObject([{ unsent: 1 }]);
    w.ext().deleted = false;
    await w.run();
    await w.run();
    expect((await engine.cardHints(w.projectId, w.cardId)).unsent).toEqual([]);
    expect(w.ext().fields['title']).toBe('Lokal');
  });
});

describe('an item that is back (N13)', () => {
  const gone = async (rule: 'latest_wins' | 'runlane_leads') => {
    const w = await world('import');
    app.ctx.repos.syncLinks.update(w.linkId, { conflict_rule: rule });
    system.deleteItem(w.boardId, w.itemId);
    await w.run();
    return w;
  };
  const back = async (w: Awaited<ReturnType<typeof world>>) => {
    app.ctx.repos.syncLinks.update(w.linkId, { conflict_rule: 'runlane_leads' });
    w.ext().deleted = false;
    await w.run();
    return w.card().archived;
  };

  test('brings back the card the sync had archived itself', async () => {
    const w = await gone('latest_wins');
    expect(w.card().archived).toBe(true);
    expect(await back(w)).toBe(false);
  });

  test('not a card a person archived, neither by hand nor by taking over', async () => {
    const byHand = await gone('runlane_leads');
    updateCard(app.ctx, byHand.cardId, { archived: true }, user);
    expect(await back(byHand)).toBe(true);
    const taken = await gone('runlane_leads');
    await taken.decide('external');
    expect(await back(taken)).toBe(true);
  });
});
