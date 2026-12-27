/**
 * Tests of the immediate sync (`live.ts`): timers and clock are variables, the external side is the fake system or a
 * local Git repository. Nothing waits for real time.
 */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { syncMappingSchema } from '@runlane/shared';
import {
  createFakeConnector,
  FakeSystem,
  type Connector,
  type ConnectorContext,
} from '@runlane/sync-sdk';
import { addComment, moveCard, updateCard } from '../../board/cards.ts';
import { loadConfig } from '../../config.ts';
import { createTestApp, loginOwner } from '../../testing/app.ts';
import { gitFilesConfigSchema } from '../connectors/git-files/config.ts';
import { createGitFilesConnector } from '../connectors/git-files/connector.ts';
import { GitFilesTestSystem } from '../connectors/git-files/test-system.ts';
import { syncActorFor } from '../actor.ts';
import { syncRegistry } from '../registry.ts';
import { buildSyncServices } from '../services.ts';
import { SyncEngine } from './engine.ts';
import { LiveSync, type LiveDeps } from './live.ts';
import type { EngineDeps } from './types.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let clock: number;
let timers: { at: number; task: () => void }[];
let system: FakeSystem;
let engine: SyncEngine;
let live: LiveSync;
/** While set, `pull` of the fake connector waits for it (a run that takes a while). */
let gate: Promise<void> | null;
let disposals: (() => void)[];

const mapping = syncMappingSchema.parse({
  status_field: 'status',
  statuses: [{ external: 'open', target: { role: 'todo' } }],
  fields: [{ external: 'title', target: { field: 'title' } }],
  writable: ['title'],
});

const connectorContext = (signal: AbortSignal): ConnectorContext => ({
  fetch,
  credentials: { token: 'secret-token-value' },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: () => new Date(clock),
  signal,
});

function fakeConnector(config: unknown): Connector {
  const inner = createFakeConnector(system, config);
  return {
    ...inner,
    pull: async (input, ctx) => {
      await gate;
      return inner.pull(input, ctx);
    },
  };
}

function setup(
  options: { engine?: Partial<EngineDeps>; live?: Partial<LiveDeps> } = {},
  resolve: EngineDeps['resolveConnector'] = () => ({ create: fakeConnector }),
): void {
  const shared = {
    resolveConnector: resolve,
    contextFor: (_source: unknown, signal: AbortSignal) => connectorContext(signal),
    now: () => new Date(clock),
    random: () => 0.5,
  };
  engine = new SyncEngine(app.ctx, { ...shared, ...options.engine });
  live = new LiveSync(app.ctx, {
    ...shared,
    engine,
    probeSeconds: 10,
    schedule: (task, ms) => {
      const timer = { at: clock + ms, task };
      timers.push(timer);
      return () => void (timers = timers.filter((t) => t !== timer));
    },
    ...options.live,
  });
}

/** Moves the clock, running every timer that falls due and waiting for what it starts. */
async function advance(ms: number): Promise<void> {
  const end = clock + ms;
  for (;;) {
    await live.idle();
    const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!next) break;
    timers = timers.filter((t) => t !== next);
    clock = next.at;
    next.task();
  }
  clock = end;
}

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  clock = Date.UTC(2026, 0, 1);
  timers = [];
  gate = null;
  disposals = [];
  system = new FakeSystem();
});
afterEach(async () => {
  await live.stop();
  await engine.idle();
  await app.close();
  for (const dispose of disposals) dispose();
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

const newSource = (config: Record<string, unknown> = {}) =>
  app.ctx.repos.syncSources.create({ connector: 'fake', name: 'fake', config });

function newLink(
  sourceId: string,
  externalBoardId: string,
  projectId: string,
  extra: Partial<Parameters<typeof app.ctx.repos.syncLinks.create>[0]> = {},
) {
  const board = app.ctx.repos.syncBoards.upsertDiscovered(
    sourceId,
    { external_board_id: externalBoardId, name: externalBoardId },
    new Date(clock).toISOString(),
    'linked',
  ).row;
  return app.ctx.repos.syncLinks.create({
    source_id: sourceId,
    board_id: board.id,
    project_id: projectId,
    mapping,
    conflict_rule: 'manual',
    ...extra,
  });
}

const titles = (projectId: string) =>
  app.ctx.repos.cards
    .search({ project_id: projectId })
    .map((c) => c.title)
    .sort();
const runsOf = (linkId: string, kind: 'pull' | 'push' = 'pull') =>
  app.ctx.repos.syncRuns.latestByLink(linkId, 100).filter((r) => r.kind === kind).length;

/** A source with one board holding one item, and a link to a project. */
async function world(direction: 'import' | 'two_way' = 'import', slug = 'live') {
  const [boardId] = system.seedBoards(1) as [string];
  const board = system.boards.get(boardId)!;
  const item = system.createItem(board, { title: 'First', status: 'open' });
  const projectId = await newProject(slug);
  const source = newSource();
  const link = newLink(source.id, boardId, projectId, { direction });
  return { boardId, itemId: item.externalId, projectId, sourceId: source.id, linkId: link.id };
}

const external = (w: { boardId: string; itemId: string }) =>
  system.boards.get(w.boardId)!.items.get(w.itemId)!.fields['title'];

describe('watcher', () => {
  test('runs once at start, again after a change, and never while nothing changes', async () => {
    setup();
    const w = await world();
    live.start();
    await advance(0);
    expect(titles(w.projectId)).toEqual(['First']);
    const runs = app.ctx.repos.syncRuns.latestBySource(w.sourceId, 100).length;

    await advance(60_000);
    expect(system.callCount('probe')).toBe(7);
    expect(app.ctx.repos.syncRuns.latestBySource(w.sourceId, 100)).toHaveLength(runs);

    system.createItem(system.boards.get(w.boardId)!, { title: 'Second', status: 'open' });
    await advance(10_000);
    expect(titles(w.projectId)).toEqual(['First', 'Second']);
    expect(runsOf(w.linkId)).toBe(2);
  });

  test('paused sources and links are left alone and run when they come back', async () => {
    setup();
    const w = await world();
    app.ctx.repos.syncSources.update(w.sourceId, { status: 'paused' });
    live.start();
    await advance(30_000);
    expect(system.callCount('probe')).toBe(0);

    app.ctx.repos.syncSources.update(w.sourceId, { status: 'active' });
    app.ctx.repos.syncLinks.update(w.linkId, { status: 'paused' });
    await advance(10_000);
    expect(titles(w.projectId)).toEqual([]);
    app.ctx.repos.syncLinks.update(w.linkId, { status: 'active' });
    await advance(10_000);
    expect(titles(w.projectId)).toEqual(['First']);
  });

  test('failing probes back off and do not mark the link as broken', async () => {
    setup();
    const w = await world();
    live.start();
    await advance(0);
    for (let i = 0; i < 4; i += 1) system.failNext('probe', { kind: 'transient' });
    // 10 s, 20 s (7.5 s pause), 40 s (15 s), 70 s (30 s); the next one only after another 60 s.
    await advance(70_000);
    expect(system.callCount('probe')).toBe(5);
    await advance(50_000);
    expect(system.callCount('probe')).toBe(5);
    await advance(10_000);
    expect(system.callCount('probe')).toBe(6);
    expect(app.ctx.repos.syncLinks.get(w.linkId)).toMatchObject({
      status: 'active',
      last_error_code: null,
    });

    system.failNext('probe', { kind: 'rate_limited', retryAfterMs: 120_000 });
    await advance(10_000);
    const before = system.callCount('probe');
    await advance(110_000);
    expect(system.callCount('probe')).toBe(before);
    await advance(10_000);
    expect(system.callCount('probe')).toBe(before + 1);
  });

  test('a change seen while the link is running is run afterwards', async () => {
    setup();
    const w = await world();
    live.start();
    await advance(0);
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    const running = engine.runLink(w.linkId);
    system.createItem(system.boards.get(w.boardId)!, { title: 'Second', status: 'open' });
    await advance(30_000);
    expect(runsOf(w.linkId)).toBe(2);
    gate = null;
    release();
    await running;
    await advance(1000);
    expect(runsOf(w.linkId)).toBe(3);
    expect(titles(w.projectId)).toEqual(['First', 'Second']);
  });

  test('more links than the parallel limit all run', async () => {
    setup({ engine: { maxParallel: 1 } });
    const boards = system.seedBoards(3);
    const source = newSource();
    const projects: string[] = [];
    for (const [i, boardId] of boards.entries()) {
      system.createItem(system.boards.get(boardId)!, { title: `T${i}`, status: 'open' });
      projects.push(await newProject(`many-${i}`));
      newLink(source.id, boardId, projects[i]!);
    }
    live.start();
    await advance(5000);
    expect(projects.map(titles)).toEqual([['T0'], ['T1'], ['T2']]);
  });

  test('0 seconds turns the watcher off', async () => {
    setup({ live: { probeSeconds: 0 } });
    const w = await world();
    live.start();
    await advance(120_000);
    expect(system.callCount('probe')).toBe(0);
    expect(runsOf(w.linkId)).toBe(0);
  });

  test('RUNLANE_SYNC_PROBE_SECONDS is 10 by default and 0 or 5 to 3600', () => {
    setup();
    expect(loadConfig({}).syncProbeSeconds).toBe(10);
    expect(loadConfig({ RUNLANE_SYNC_PROBE_SECONDS: '0' }).syncProbeSeconds).toBe(0);
    expect(loadConfig({ RUNLANE_SYNC_PROBE_SECONDS: '3600' }).syncProbeSeconds).toBe(3600);
    for (const bad of ['4', '3601', '-1', '1.5'])
      expect(() => loadConfig({ RUNLANE_SYNC_PROBE_SECONDS: bad })).toThrow();
  });
});

describe('a source set up anew', () => {
  test('a connector without its own identity finds its cards again once the old source is gone', async () => {
    setup();
    const w = await world();
    await engine.runLink(w.linkId);
    app.ctx.repos.syncSources.delete(w.sourceId);
    const link = newLink(newSource().id, w.boardId, w.projectId);
    await engine.runLink(link.id);
    expect(titles(w.projectId)).toEqual(['First']);
  });
});

describe('way back', () => {
  async function twoWay(probeSeconds = 0) {
    setup({ live: { probeSeconds } });
    const w = await world('two_way');
    await engine.runLink(w.linkId);
    const cardId = app.ctx.repos.cards.search({ project_id: w.projectId })[0]!.id;
    live.start();
    await advance(5000);
    return { ...w, cardId };
  }
  const edit = (cardId: string, title: string, actor = 'user:tester') =>
    updateCard(app.ctx, cardId, { title }, actor as 'user:tester');

  test('a local change runs the link once after a quiet time, without a loop', async () => {
    const w = await twoWay(10);
    const pulls = runsOf(w.linkId);
    edit(w.cardId, 'One');
    await advance(1000);
    edit(w.cardId, 'Two');
    await advance(1500);
    expect(runsOf(w.linkId)).toBe(pulls);
    await advance(500);
    expect(external(w)).toBe('Two');
    expect(runsOf(w.linkId)).toBe(pulls + 1);
    // The source changed by our own write: the watcher reads it once, then it is quiet.
    await advance(10_000);
    const after = runsOf(w.linkId);
    expect(after).toBeLessThanOrEqual(pulls + 2);
    await advance(120_000);
    expect(runsOf(w.linkId)).toBe(after);
  });

  test('turning a link to two-way sends what differs, and lists it until then', async () => {
    setup({ live: { probeSeconds: 0 } });
    app.ctx.sync = buildSyncServices(app.ctx, engine, () => syncRegistry(app.ctx), live);
    const w = await world('import');
    app.ctx.repos.syncLinks.update(w.linkId, { conflict_rule: 'runlane_leads' });
    await engine.runLink(w.linkId);
    live.start();
    await advance(5000);
    const cardId = app.ctx.repos.cards.search({ project_id: w.projectId })[0]!.id;
    edit(cardId, 'Ours');
    await advance(5000);
    const link = () =>
      app.inject({ url: `/api/projects/${w.projectId}/sync-links/${w.linkId}`, cookies });
    expect((await link()).json().link.unreported_cards).toBe(1);

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${w.projectId}/sync-links/${w.linkId}`,
      cookies,
      payload: { direction: 'two_way' },
    });
    expect(response.statusCode, response.body).toBe(200);
    const unsent = async () => (await engine.cardHints(w.projectId, cardId)).unsent;
    expect(await unsent()).toMatchObject([{ field: 'title', reason: 'pending' }]);
    expect(external(w)).toBe('First');
    await advance(3000);
    expect(external(w)).toBe('Ours');
    expect(await unsent()).toEqual([]);
  });

  test('no run without something to send', async () => {
    const w = await twoWay();
    const pulls = runsOf(w.linkId);
    updateCard(app.ctx, w.cardId, { priority: 'hoch' }, 'user:tester');
    await advance(30_000);
    edit(w.cardId, 'By the sync', syncActorFor(w.linkId));
    await advance(30_000);
    expect(runsOf(w.linkId)).toBe(pulls);
    expect(timers).toEqual([]);
  });

  test('a move the source cannot take is noted at the card right away, once', async () => {
    const w = await twoWay();
    const columns = app.ctx.repos.columns.listByProject(w.projectId);
    const start = app.ctx.repos.cards.get(w.cardId)!.column_id;
    const attention = () => app.ctx.repos.syncItems.attentionByProject(w.projectId);
    app.ctx.repos.syncLinks.update(w.linkId, {
      conflict_rule: 'runlane_leads',
      mapping: { ...mapping, writable: ['title', 'status'] },
    });
    const pulls = runsOf(w.linkId);
    moveCard(
      app.ctx,
      w.cardId,
      { column_id: columns.find((c) => c.role === 'review')!.id },
      'user:tester',
    );
    await advance(30_000);
    expect(attention()).toEqual([{ card_id: w.cardId, hints: 0, unsent: 1 }]);
    expect(runsOf(w.linkId)).toBe(pulls + 1);
    moveCard(app.ctx, w.cardId, { column_id: start }, 'user:tester');
    await advance(30_000);
    expect(attention()).toEqual([]);
  });

  test('a comment of a person is sent', async () => {
    const w = await twoWay();
    addComment(app.ctx, w.cardId, { body: 'Hello', kind: 'comment' }, 'user:tester');
    await advance(5000);
    expect(system.callCount('addComment')).toBe(1);
  });

  test('changes while the link is running are sent afterwards', async () => {
    const w = await twoWay();
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    const running = engine.runLink(w.linkId);
    edit(w.cardId, 'During the run');
    await advance(5000);
    expect(external(w)).toBe('First');
    gate = null;
    release();
    await running;
    await advance(1000);
    expect(external(w)).toBe('During the run');
  });

  test('a change from before the start is sent, and nothing after stop', async () => {
    setup({ live: { probeSeconds: 0 } });
    const w = await world('two_way');
    await engine.runLink(w.linkId);
    const cardId = app.ctx.repos.cards.search({ project_id: w.projectId })[0]!.id;
    edit(cardId, 'While stopped');
    live.start();
    await advance(5000);
    expect(external(w)).toBe('While stopped');
    await live.stop();
    edit(cardId, 'After stop');
    expect(timers).toEqual([]);
  });
});

describe('git-files source', () => {
  test('a commit in the repository becomes a card', async () => {
    const config = {
      repository: { provider: 'github', owner: 'example', name: 'boards' },
      mapping: { fields: { title: 'title', status: 'column' } },
    };
    let repository: GitFilesTestSystem | null = null;
    setup({}, () => ({
      create: (raw) =>
        createGitFilesConnector({ remote: (c, cred) => repository!.remoteFactory(c, cred) }, raw),
    }));
    repository = new GitFilesTestSystem(gitFilesConfigSchema.parse(config));
    disposals.push(() => repository!.dispose());
    const [boardId] = repository.seedBoards(1) as [string];
    const projectId = await newProject('git');
    const source = newSource(config);
    const link = newLink(source.id, boardId, projectId);
    live.start();
    await advance(20_000);
    expect(titles(projectId)).toEqual([]);
    expect(runsOf(link.id)).toBe(1);

    repository.seedItems(boardId, 1);
    await advance(10_000);
    expect(titles(projectId)).toEqual(['Item 0']);
    expect(runsOf(link.id)).toBe(2);
  });
});

describe('what a run must respect', () => {
  test('pausing during a run stays, and nothing is sent afterwards', async () => {
    setup();
    const w = await world('two_way');
    await engine.runLink(w.linkId);
    const card = app.ctx.repos.cards.search({ project_id: w.projectId })[0]!;
    updateCard(app.ctx, card.id, { title: 'Local' }, 'user:test');
    let open!: () => void;
    gate = new Promise((done) => (open = done));
    const run = engine.runLink(w.linkId);
    app.ctx.repos.syncLinks.update(w.linkId, { status: 'paused' });
    open();
    await run;
    expect(app.ctx.repos.syncLinks.get(w.linkId)!.status).toBe('paused');
    expect(external(w)).toBe('First');
  });

  test('a failing source and link are probed and come back on their own', async () => {
    setup();
    const w = await world();
    app.ctx.repos.syncSources.update(w.sourceId, {
      status: 'error',
      last_error_code: 'transient',
    });
    app.ctx.repos.syncLinks.update(w.linkId, { status: 'error', last_error_code: 'not_found' });
    live.start();
    await advance(0);
    expect(app.ctx.repos.syncSources.get(w.sourceId)!.status).toBe('active');
    expect(app.ctx.repos.syncLinks.get(w.linkId)!.status).toBe('active');
    expect(titles(w.projectId)).toEqual(['First']);
  });

  test('what a person has to fix is left alone', async () => {
    setup();
    const w = await world();
    app.ctx.repos.syncSources.update(w.sourceId, {
      status: 'error',
      last_error_code: 'unauthorized',
    });
    live.start();
    await advance(30_000);
    expect(system.callCount('probe')).toBe(0);
  });

  test('a failed link with a schedule is tried again by the engine after a pause', async () => {
    setup();
    const w = await world();
    app.ctx.repos.syncSources.update(w.sourceId, { schedule: '0 0 1 1 *' });
    system.failNext('pull', { kind: 'permanent' });
    await engine.runLink(w.linkId);
    expect(app.ctx.repos.syncLinks.get(w.linkId)!.status).toBe('error');
    engine.tick();
    await engine.idle();
    expect(app.ctx.repos.syncLinks.get(w.linkId)!.status).toBe('error');
    clock += 60 * 60_000;
    engine.tick();
    await engine.idle();
    expect(app.ctx.repos.syncLinks.get(w.linkId)!.status).toBe('active');
  });

  test('only links of changed boards run, and none for the own writes of the connector', async () => {
    const own: Record<string, string[]> = {};
    const states: Record<string, string> = {};
    setup({}, () => ({
      create: (config) => ({
        ...fakeConnector(config),
        probe: async () => ({ revision: JSON.stringify(states), boards: { ...states }, own }),
      }),
    }));
    const [one, two] = system.seedBoards(2) as [string, string];
    states[one] = 'a1';
    states[two] = 'b1';
    const source = newSource();
    const first = newLink(source.id, one, await newProject('one'));
    const second = newLink(source.id, two, await newProject('two'));
    live.start();
    await advance(0);
    expect([runsOf(first.id), runsOf(second.id)]).toEqual([1, 1]);
    const discoveries = () => app.ctx.repos.syncRuns.latestBySource(source.id, 100).length;

    states[two] = 'b2';
    await advance(10_000);
    expect([runsOf(first.id), runsOf(second.id)]).toEqual([1, 2]);

    const before = discoveries();
    states[one] = 'a2';
    own[one] = ['a1'];
    await advance(10_000);
    expect([runsOf(first.id), runsOf(second.id)]).toEqual([1, 2]);
    expect(discoveries()).toBe(before);
  });
});
