import { indexExisting, importedEvidence } from '../../../automation/source-evidence.ts';
/**
 * Profile "Personal Cockpit" (SY-8) for the `git-files` connector: several boards of ONE source become several
 * projects, removed cards are archived, only the column and the back reference are written, `wer` never, and every
 * write also lands in `board/log.json`. All data is invented.
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest';
import { isFieldWritable, syncMappingSchema } from '@runlane/shared';
import { SyncError, type Connector, type ConnectorContext } from '@runlane/sync-sdk';
import { createTestApp, loginOwner } from '../../../testing/app.ts';
import { SyncEngine } from '../../engine/engine.ts';
import { profileForSource, syncProfileOf } from '../../profiles.ts';
import { applyPreset, gitFilesConfigSchema, gitFilesInputSchema } from './config.ts';
import { createGitFilesConnector } from './connector.ts';
import { PERSONAL_COCKPIT_MAPPING } from './presets.ts';
import { GitFilesTestSystem } from './test-system.ts';

const SOURCE_CONFIG = {
  repository: { provider: 'github', owner: 'example', name: 'boards' },
  preset: 'personal-cockpit',
  writeMode: 'direct',
};

const board = (title: string, cards: unknown[]) => ({
  title,
  columns: [
    { id: 'tech', title: 'Technik' },
    { id: 'ask', title: 'Entscheidungen' },
    { id: 'done', title: 'Erledigt (Juni)' },
  ],
  cards,
});
const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const systems: GitFilesTestSystem[] = [];
afterAll(() => systems.forEach((s) => s.dispose()));

const ctx = (): ConnectorContext => ({
  fetch: () => Promise.reject(new Error('no network')),
  credentials: { token: 'test-token-value-1234' },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: () => new Date('2026-06-01T10:00:00.000Z'),
  signal: new AbortController().signal,
});

function seed() {
  const system = new GitFilesTestSystem(gitFilesConfigSchema.parse(applyPreset(SOURCE_CONFIG)));
  systems.push(system);
  const files: Record<string, unknown> = {
    'board/overview.json': {
      projects: [
        { slug: 'zeta', title: 'Zeta' },
        { slug: 'alpha', title: 'Alpha' },
      ],
    },
    'board/log.json': { entries: [] },
    'board/projects/alpha.json': board('Alpha-Garten', [
      { id: 'a-1', column: 'tech', title: 'Beete sortieren', wer: 'Claude', priority: 'hoch' },
      { id: 'a-2', column: 'ask', title: 'Wasserhahn wählen', wer: 'Alex kurz' },
    ]),
    'board/projects/mid.json': board('Mittelweg', [
      { id: 'm-1', column: 'done', title: 'Zaun streichen', wer: 'Claude' },
    ]),
    'board/projects/zeta.json': board('Zeta-Haus', [
      { id: 'z-1', column: 'tech', title: 'Dach prüfen', wer: 'Claude', wann: 'im Frühjahr' },
    ]),
  };
  for (const [path, doc] of Object.entries(files)) system.writeFile(path, pretty(doc));
  return system;
}

function connectorFor(system: GitFilesTestSystem, extra: Record<string, unknown> = {}): Connector {
  return createGitFilesConnector(
    { remote: (c, credentials) => system.remoteFactory(c, credentials) },
    { ...SOURCE_CONFIG, ...extra },
  );
}

describe('configuration preset', () => {
  test('fills the Cockpit paths and keeps `wer` protected even if the source says nothing', () => {
    const parsed = gitFilesInputSchema.parse(SOURCE_CONFIG) as ReturnType<
      typeof gitFilesConfigSchema.parse
    >;
    expect(parsed.pathPattern).toBe('board/projects/*.json');
    expect(parsed.protected).toContain('wer');
    expect(parsed.changeLog?.path).toBe('board/log.json');
  });

  test('a source cannot take `wer` out of the protected list', () => {
    const parsed = gitFilesInputSchema.parse({
      ...SOURCE_CONFIG,
      protected: ['check'],
    }) as ReturnType<typeof gitFilesConfigSchema.parse>;
    expect(parsed.protected.sort()).toEqual(['check', 'wer']);
  });

  test('profile is registered for git-files', () => {
    const profile = syncProfileOf({} as never, 'git-files', 'personal-cockpit');
    expect(profile?.status_field).toBe('role');
    expect(syncProfileOf({} as never, 'git-files', 'unknown')).toBeUndefined();
  });

  test('wer is never writable, even when a mapping lists it', () => {
    const mapping = syncMappingSchema.parse({
      ...PERSONAL_COCKPIT_MAPPING,
      writable: ['role', 'wer'],
    });
    expect(isFieldWritable(mapping, 'wer')).toBe(false);
    expect(isFieldWritable(mapping, 'role')).toBe(true);
    // The profile allows exactly the column and the back reference.
    const profile = syncMappingSchema.parse(PERSONAL_COCKPIT_MAPPING);
    expect(profile.writable.sort()).toEqual(['role', 'runlane_card']);
    expect(profile.protected).toContain('wer');
  });
});

describe('boards of one source', () => {
  test('are listed in the order of overview.json, named by their title', async () => {
    const system = seed();
    const page = await connectorFor(system).listBoards({ cursor: null }, ctx());
    expect(page.boards.map((b) => [b.boardId, b.name])).toEqual([
      ['board/projects/zeta.json', 'Zeta-Haus'],
      ['board/projects/alpha.json', 'Alpha-Garten'],
      ['board/projects/mid.json', 'Mittelweg'],
    ]);
    expect(page.boards[0]?.columns?.map((c) => c.title)).toEqual([
      'Technik',
      'Entscheidungen',
      'Erledigt (Juni)',
    ]);
  });

  test('a broken overview.json never hides the boards', async () => {
    const system = seed();
    system.writeFile('board/overview.json', '{ nope');
    const page = await connectorFor(system).listBoards({ cursor: null }, ctx());
    expect(page.boards.map((b) => b.boardId)).toEqual([
      'board/projects/alpha.json',
      'board/projects/mid.json',
      'board/projects/zeta.json',
    ]);
  });

  test('pull gives roles, kind, labels; the column is not repeated in the text', async () => {
    const system = seed();
    const page = await connectorFor(system).pull(
      { boardId: 'board/projects/alpha.json', cursor: null, since: null },
      ctx(),
    );
    const byId = Object.fromEntries(page.items.map((i) => [i.externalId, i.fields]));
    expect(byId['a-1']).toMatchObject({ role: 'todo', kind: 'code', labels: ['cockpit'] });
    expect(byId['a-2']).toMatchObject({ role: 'waiting', kind: 'action' });
    // A card that moves in the source must not look like a changed text.
    expect(String(byId['a-1']?.['text'])).not.toContain('Gruppe im');
  });
});

describe('shapes that real boards have (invented data)', () => {
  const pullBoard = async (system: GitFilesTestSystem, name: string) =>
    connectorFor(system).pull(
      { boardId: `board/projects/${name}.json`, cursor: null, since: null },
      ctx(),
    );
  const roleOf = (
    page: { items: { externalId: string; fields: Record<string, unknown> }[] },
    id: string,
  ) => page.items.find((i) => i.externalId === id)?.fields['role'];

  test('a card without id, a second card with a taken id and an entry that is no card are skipped, the board stays valid', async () => {
    const system = seed();
    system.writeFile(
      'board/projects/rough.json',
      pretty(
        board('Rough', [
          { id: 'r-1', column: 'tech', title: 'Eins' },
          { column: 'tech', title: 'Ohne Kennung' },
          { id: '', column: 'tech', title: 'Leere Kennung' },
          { id: 'r-1', column: 'tech', title: 'Doppelt' },
          'kein Objekt',
          null,
          { id: 7, column: 'tech', title: 'Nummer' },
        ]),
      ),
    );
    const page = await pullBoard(system, 'rough');
    expect(page.items.map((i) => i.externalId).sort()).toEqual(['7', 'r-1']);
    expect(page.items.find((i) => i.externalId === 'r-1')?.fields['title']).toBe('Eins');
    expect(page.skipped).toBe(5);
  });

  test('a clean board reports no skipped cards', async () => {
    const page = await pullBoard(seed(), 'alpha');
    expect(page.skipped).toBeUndefined();
  });

  test('a card with a field above the limit is skipped, the others arrive', async () => {
    const system = seed();
    system.writeFile(
      'board/projects/big.json',
      pretty(
        board('Big', [
          { id: 'b-1', column: 'tech', title: 'Klein' },
          { id: 'b-2', column: 'tech', title: 'Gross', evidence: 'x'.repeat(70_000) },
        ]),
      ),
    );
    const page = await pullBoard(system, 'big');
    expect(page.items.map((i) => i.externalId)).toEqual(['b-1']);
    expect(page.skipped).toBe(1);
  });

  test('a board without columns or with an empty card list is still a board', async () => {
    const system = seed();
    system.writeFile(
      'board/projects/bare.json',
      pretty({ title: 'Bare', cards: [{ id: 'x-1', column: 'nowhere', title: 'Lose' }] }),
    );
    system.writeFile(
      'board/projects/empty.json',
      pretty({ title: 'Empty', columns: [], cards: [] }),
    );
    const listed = await connectorFor(system).listBoards({ cursor: null }, ctx());
    expect(listed.boards.find((b) => b.boardId.endsWith('bare.json'))?.columns).toBeUndefined();
    expect((await pullBoard(system, 'empty')).items).toEqual([]);
    const bare = await pullBoard(system, 'bare');
    expect(roleOf(bare, 'x-1')).toBe('todo');
  });

  test('roles follow the column title and `wer` the way the Cockpit uses them', async () => {
    const system = seed();
    system.writeFile(
      'board/projects/roles.json',
      pretty({
        title: 'Roles',
        columns: [
          { id: 'a', title: 'Technik' },
          { id: 'b', title: 'Entscheidung nötig' },
          { id: 'c', title: 'Wartet auf dich' },
          { id: 'd', title: 'Erledigt' },
          { id: 'e', title: 'Erledigt im Mai' },
        ],
        cards: [
          { id: '1', column: 'a', title: 't' },
          { id: '2', column: 'a', title: 't', wer: 'Claude' },
          { id: '3', column: 'a', title: 't', wer: 'Martin' },
          { id: '4', column: 'a', title: 't', wer: 'Martin kurz' },
          { id: '5', column: 'b', title: 't', wer: 'Claude' },
          { id: '6', column: 'c', title: 't' },
          { id: '7', column: 'd', title: 't', wer: 'Martin' },
          { id: '8', column: 'e', title: 't' },
          { id: '9', column: 'a', title: 't', wann: 'zum Go-live' },
          { id: '10', column: 'a', title: 't', wer: 'claude' },
          { id: '11', column: 'a', title: 't', wer: 'Martin', wann: 'zum Go-live' },
          { id: '12', column: 'b', title: 't', wann: 'zum Go-live' },
          { id: '13', column: 'd', title: 't', wann: 'zum Go-live' },
        ],
      }),
    );
    const page = await pullBoard(system, 'roles');
    const roles = Object.fromEntries(page.items.map((i) => [i.externalId, i.fields['role']]));
    expect(roles).toEqual({
      '1': 'todo',
      '2': 'todo',
      '3': 'waiting',
      '4': 'waiting',
      '5': 'waiting',
      '6': 'waiting',
      '7': 'done',
      '8': 'done',
      '9': 'backlog',
      '10': 'todo',
      '11': 'backlog',
      '12': 'backlog',
      '13': 'done',
    });
    expect(page.items.find((i) => i.externalId === '3')?.fields['kind']).toBe('action');
    expect(page.items.find((i) => i.externalId === '2')?.fields['kind']).toBe('code');
  });

  test('the run counts skipped cards', async () => {
    const system = seed();
    system.writeFile(
      'board/projects/rough.json',
      pretty(
        board('Rough', [
          { id: 'r-1', column: 'tech', title: 'Eins' },
          { column: 'tech', title: 'Ohne' },
        ]),
      ),
    );
    const app = await createTestApp();
    try {
      await loginOwner(app);
      const engine = new SyncEngine(app.ctx, {
        resolveConnector: (name) =>
          name === 'git-files'
            ? {
                create: (config) =>
                  createGitFilesConnector(
                    { remote: (c, cr) => system.remoteFactory(c, cr) },
                    config,
                  ),
              }
            : undefined,
        contextFor: (_s, signal) => ({ ...ctx(), now: () => new Date(), signal }),
        profileFor: profileForSource(app.ctx),
        alert: () => {},
      });
      const source = app.ctx.repos.syncSources.create({
        connector: 'git-files',
        name: 'cockpit',
        config: SOURCE_CONFIG,
        schedule: null,
        new_boards: 'auto_create',
      });
      await engine.runDiscovery(source.id);
      const roughBoards = app.ctx.repos.syncBoards
        .listBySource(source.id)
        .filter((b) => b.external_board_id.endsWith('rough.json'));
      const link = app.ctx.repos.syncLinks
        .listBySource(source.id)
        .find((l) => l.board_id === roughBoards[0]?.id)!;
      const outcome = await engine.runLink(link.id);
      expect(outcome.status).toBe('succeeded');
      if (outcome.status === 'succeeded') {
        expect(outcome.counts['created']).toBe(1);
        expect(outcome.counts['skipped_invalid']).toBe(1);
      }
      await engine.idle();
    } finally {
      await app.close();
    }
  });
});

describe('through the engine', () => {
  let app: FastifyInstance;
  let cookies: Record<string, string>;
  beforeEach(async () => {
    app = await createTestApp();
    cookies = await loginOwner(app);
  });
  afterEach(async () => {
    await app.close();
  });

  function engineFor(
    system: GitFilesTestSystem,
    pullError: () => SyncError | null = () => null,
  ): SyncEngine {
    return new SyncEngine(app.ctx, {
      resolveConnector: (name) =>
        name === 'git-files'
          ? {
              create: (config) => {
                const inner = createGitFilesConnector(
                  { remote: (c, cr) => system.remoteFactory(c, cr) },
                  config,
                );
                return {
                  ...inner,
                  pull: async (input, context) => {
                    const error = pullError();
                    if (error) throw error;
                    return inner.pull(input, context);
                  },
                };
              },
            }
          : undefined,
      contextFor: (_s, signal) => ({ ...ctx(), now: () => new Date(), signal }),
      profileFor: profileForSource(app.ctx),
      alert: () => {},
    });
  }

  test('evidence joins an earlier GitHub issue by the exact Cockpit source URL after repeated pulls', async () => {
    const system = seed();
    system.writeFile(
      'board/projects/alpha.json',
      pretty(
        board('Alpha', [
          {
            id: 'a-1',
            column: 'tech',
            title: 'Same',
            source: 'https://github.com/acme/demo/issues/42',
          },
          {
            id: 'a-2',
            column: 'tech',
            title: 'Same',
            source: 'https://github.com/other/demo/issues/42',
          },
        ]),
      ),
    );
    const engine = engineFor(system);
    const { repos } = app.ctx;
    const source = repos.syncSources.create({
      connector: 'git-files',
      name: 'cockpit',
      config: SOURCE_CONFIG,
      schedule: null,
      new_boards: 'auto_create',
    });
    expect((await engine.runDiscovery(source.id)).status).toBe('succeeded');
    const found = repos.syncBoards
      .listBySource(source.id)
      .find((b) => b.external_board_id.endsWith('/alpha.json'))!;
    const link = repos.syncLinks.listBySource(source.id).find((l) => l.board_id === found.id)!;
    const original = repos.cards.create({
      title: 'Different',
      project_id: link.project_id,
      column_id: repos.columns.listByProject(link.project_id)[0]!.id,
      external_ref: {
        provider: 'github',
        type: 'issue',
        id: 'acme/demo#42',
        url: 'https://github.com/acme/demo/issues/42',
      },
    });
    indexExisting(app.ctx, 0);
    for (let i = 0; i < 2; i++) expect((await engine.runLink(link.id)).status).toBe('succeeded');
    const related = importedEvidence(app.ctx, original);
    expect(related).toHaveLength(1);
    expect(repos.cards.get(related[0]!.id)?.external_ref?.id).toBe('a-1');
    expect(repos.cards.get(original.id)).toEqual(original);
    expect(repos.runs.list()).toHaveLength(0);
    await engine.idle();
  }, 30000);

  test('three boards of one source become three projects with the profile (auto_create)', async () => {
    const system = seed();
    const engine = engineFor(system);
    const source = app.ctx.repos.syncSources.create({
      connector: 'git-files',
      name: 'cockpit',
      config: SOURCE_CONFIG,
      schedule: null,
      new_boards: 'auto_create',
    });
    expect((await engine.runDiscovery(source.id)).status).toBe('succeeded');
    const links = app.ctx.repos.syncLinks.listBySource(source.id);
    expect(links).toHaveLength(3);
    // The connector can write and the profile has writable fields: both ways by default.
    expect(links.every((l) => l.direction === 'two_way')).toBe(true);
    for (const link of links) {
      expect(link.mapping.status_field).toBe('role');
      expect(link.mapping.protected).toContain('wer');
      expect((await engine.runLink(link.id)).status).toBe('succeeded');
    }
    const projects = new Set(links.map((l) => l.project_id));
    expect(projects.size).toBe(3);
    const titles = (id: string) =>
      app.ctx.repos.cards
        .search({ project_id: id })
        .map((c) => c.title)
        .sort();
    expect([...projects].flatMap(titles).sort()).toEqual([
      'Beete sortieren',
      'Dach prüfen',
      'Wasserhahn wählen',
      'Zaun streichen',
    ]);
    // Never into a column that starts runs, and nothing started.
    for (const card of app.ctx.repos.cards.search({})) {
      expect(app.ctx.repos.columns.get(card.column_id)?.trigger).toBeNull();
    }
    const alpha = app.ctx.repos.cards.search({}).find((c) => c.title === 'Wasserhahn wählen')!;
    expect(app.ctx.repos.columns.get(alpha.column_id)?.role).toBe('waiting');
    expect(alpha.kind).toBe('action');
    expect(alpha.fields).toMatchObject({ wer: 'Alex kurz' });
    await engine.idle();
  });

  /** One board file with `count` cards, discovered and pulled once; `rename` moves it to `neu.json`. */
  async function renameWorld(count: number, pullError: () => SyncError | null = () => null) {
    const cards = ['Eins', 'Zwei', 'Drei'].slice(0, count).map((title, i) => ({
      id: `r-${i}`,
      column: 'tech',
      title,
    }));
    const system = new GitFilesTestSystem(gitFilesConfigSchema.parse(applyPreset(SOURCE_CONFIG)));
    systems.push(system);
    system.writeFile('board/projects/alt.json', pretty(board('Alt', cards)));
    const engine = engineFor(system, pullError);
    const source = app.ctx.repos.syncSources.create({
      connector: 'git-files',
      name: 'cockpit',
      config: SOURCE_CONFIG,
      schedule: null,
      new_boards: 'auto_create',
    });
    await engine.runDiscovery(source.id);
    const [link] = app.ctx.repos.syncLinks.listBySource(source.id);
    await engine.runLink(link!.id);
    const rename = (kept = count) => {
      system.sync();
      system.git(['rm', '--quiet', 'board/projects/alt.json'], system.workDir);
      system.git(['commit', '--quiet', '-m', 'rename'], system.workDir);
      system.git(['push', '--quiet', 'origin', 'main'], system.workDir);
      system.writeFile(
        'board/projects/neu.json',
        pretty(
          board(
            'Neu',
            cards.map((c, i) => (i < kept ? c : { ...c, title: `${c.title} anders` })),
          ),
        ),
      );
    };
    const links = () => app.ctx.repos.syncLinks.listBySource(source.id);
    const boardOfLink = () => app.ctx.repos.syncBoards.get(links()[0]!.board_id)!.external_board_id;
    return { engine, source, link: link!, rename, links, boardOfLink };
  }

  test.each([
    ['moves the link to the renamed board file', 3, 3, 1],
    ['moves an identical small board', 2, 2, 1],
    ['makes a new project for a file with other elements', 3, 1, 2],
    ['makes a new project for a small board that is not identical', 2, 1, 2],
  ])('%s', async (_name, count, kept, projects) => {
    const w = await renameWorld(count);
    const before = app.ctx.repos.cards.search({}).map((c) => c.id);
    w.rename(kept);
    expect((await w.engine.runDiscovery(w.source.id)).status).toBe('succeeded');
    expect(w.links()).toHaveLength(projects);
    if (projects === 1) {
      expect(w.boardOfLink()).toBe('board/projects/neu.json');
      expect((await w.engine.runLink(w.link.id)).status).toBe('succeeded');
      const after = app.ctx.repos.cards.search({});
      expect(after.map((c) => c.id).sort()).toEqual(before.sort());
      expect(after[0]!.external_ref).toMatchObject({
        external_board_id: 'board/projects/neu.json',
        origin: expect.any(String),
      });
    }
    await w.engine.idle();
  });

  test.each(['rate_limited', 'unauthorized', 'permanent', 'invalid_config'] as const)(
    'never makes a second project while the new file cannot be read (%s)',
    async (kind) => {
      let broken = false;
      const w = await renameWorld(3, () => (broken ? new SyncError(kind, 'no') : null));
      w.rename();
      broken = true;
      await w.engine.runDiscovery(w.source.id);
      expect(w.links()).toHaveLength(1);
      broken = false;
      app.ctx.repos.syncSources.update(w.source.id, { status: 'active' });
      await w.engine.runDiscovery(w.source.id);
      expect(w.links()).toHaveLength(1);
      expect(w.boardOfLink()).toBe('board/projects/neu.json');
      await w.engine.idle();
    },
  );

  test('a run of the renamed board follows it instead of reporting it as missing', async () => {
    const w = await renameWorld(3);
    w.rename();
    expect((await w.engine.runLink(w.link.id)).status).toBe('succeeded');
    expect(w.boardOfLink()).toBe('board/projects/neu.json');
    expect(w.links()[0]!.last_error_code).toBeNull();
    await w.engine.idle();
  });

  test('a card taken out of the file is archived, never deleted', async () => {
    const system = seed();
    const engine = engineFor(system);
    const source = app.ctx.repos.syncSources.create({
      connector: 'git-files',
      name: 'cockpit',
      config: SOURCE_CONFIG,
      schedule: null,
      new_boards: 'auto_create',
    });
    await engine.runDiscovery(source.id);
    const links = app.ctx.repos.syncLinks.listBySource(source.id);
    for (const link of links) await engine.runLink(link.id);
    system.foreignEdit('board/projects/alpha.json', (doc) => {
      doc.cards = doc.cards.filter((c) => c['id'] !== 'a-1');
    });
    for (const link of links) await engine.runLink(link.id);
    const find = () =>
      app.ctx.repos.cards
        .search({ include_archived: true } as never)
        .find((c) => c.title === 'Beete sortieren')!;
    // The card stays and carries a hint; taking it over archives it.
    expect(find().archived).toBe(false);
    const [hint] = links.flatMap((l) => app.ctx.repos.syncConflicts.listOpenByLink(l.id));
    expect(hint?.field).toBe('deleted');
    await engine.resolveConflict(hint!.id, 'external', 'user:tester');
    expect(find().archived).toBe(true);
    const kept = app.ctx.repos.cards.search({}).find((c) => c.title === 'Wasserhahn wählen');
    expect(kept?.archived).toBe(false);
    await engine.idle();
    void cookies;
  });
});

describe('writing back', () => {
  test('moves the column through `role`, adds a log entry in the same commit, leaves `wer` alone', async () => {
    const system = seed();
    const connector = connectorFor(system);
    const boardId = 'board/projects/alpha.json';
    const page = await connector.pull({ boardId, cursor: null, since: null }, ctx());
    const first = page.items.find((i) => i.externalId === 'a-1')!;
    const before = system.git(['rev-parse', 'main'], system.remoteDir).trim();
    const [result] = await connector.push!(
      {
        boardId,
        changes: [
          {
            idempotencyKey: 'k1',
            op: 'update',
            externalId: 'a-1',
            baseVersion: first.version,
            fields: { role: 'done', runlane_card: 'https://runlane.example/p/alpha/c/1' },
          },
        ],
      },
      ctx(),
    );
    expect(result?.status).toBe('applied');
    const doc = system.readDoc(boardId);
    const card = doc.cards.find((c) => c['id'] === 'a-1')!;
    expect(card['column']).toBe('done');
    expect(card['runlane_card']).toBe('https://runlane.example/p/alpha/c/1');
    expect(card['wer']).toBe('Claude');
    expect(card['title']).toBe('Beete sortieren');
    // One commit changed exactly the board file and the log.
    const changed = system
      .git(['diff', '--name-only', before, 'main'], system.remoteDir)
      .trim()
      .split('\n')
      .sort();
    expect(changed).toEqual(['board/log.json', boardId]);
    expect(system.git(['rev-list', '--count', `${before}..main`], system.remoteDir).trim()).toBe(
      '1',
    );
    const log = JSON.parse(system.git(['show', 'main:board/log.json'], system.remoteDir));
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({
      project: 'alpha',
      kind: 'Sync',
      by: 'runlane',
      at: '2026-06-01T10:00:00.000Z',
    });
    expect(Object.keys(log.entries[0]).sort()).toEqual(
      ['at', 'by', 'kind', 'project', 'what', 'why'].sort(),
    );
    expect(log.entries[0].what).not.toContain('Beete');
  });

  test('refuses `wer`, any other field and an unknown role; nothing is committed', async () => {
    const system = seed();
    const connector = connectorFor(system);
    const boardId = 'board/projects/alpha.json';
    const page = await connector.pull({ boardId, cursor: null, since: null }, ctx());
    const version = page.items[0]!.version;
    const head = system.remoteHead();
    const attempt = async (fields: Record<string, string>) =>
      (
        await connector.push!(
          {
            boardId,
            changes: [
              {
                idempotencyKey: `k-${Object.keys(fields)[0]}`,
                op: 'update',
                externalId: 'a-1',
                baseVersion: version,
                fields,
              },
            ],
          },
          ctx(),
        )
      )[0];
    expect(await attempt({ wer: 'Alex' })).toMatchObject({
      status: 'rejected',
      code: 'field_not_writable',
    });
    expect(await attempt({ title: 'Anders' })).toMatchObject({
      status: 'rejected',
      code: 'field_not_writable',
    });
    expect(await attempt({ labels: 'x' })).toMatchObject({ code: 'field_not_writable' });
    // No column stands for this value: it is not sent, and that is no error.
    expect(await attempt({ role: 'running' })).toMatchObject({
      status: 'applied',
      skipped: ['role'],
    });
    expect(system.remoteHead()).toBe(head);
  });

  test('keeps at most 300 entries, newest first, and leaves a foreign log file alone', async () => {
    const system = seed();
    system.writeFile(
      'board/log.json',
      pretty({
        entries: Array.from({ length: 300 }, (_, i) => ({ at: `old-${i}`, what: 'x' })),
      }),
    );
    const connector = connectorFor(system);
    const boardId = 'board/projects/alpha.json';
    const page = await connector.pull({ boardId, cursor: null, since: null }, ctx());
    await connector.push!(
      {
        boardId,
        changes: [
          {
            idempotencyKey: 'k1',
            op: 'update',
            externalId: 'a-1',
            baseVersion: page.items[0]!.version,
            fields: { role: 'done' },
          },
        ],
      },
      ctx(),
    );
    const log = JSON.parse(system.git(['show', 'main:board/log.json'], system.remoteDir));
    expect(log.entries).toHaveLength(300);
    expect(log.entries[0].by).toBe('runlane');
    expect(log.entries[299].at).toBe('old-298');

    // A log file that is not a log is never overwritten; the board change still goes through.
    system.writeFile('board/log.json', pretty({ entries: 'kaputt' }));
    const again = await connector.pull({ boardId, cursor: null, since: null }, ctx());
    const [result] = await connector.push!(
      {
        boardId,
        changes: [
          {
            idempotencyKey: 'k2',
            op: 'update',
            externalId: 'a-2',
            baseVersion: again.items.find((i) => i.externalId === 'a-2')!.version,
            fields: { role: 'done' },
          },
        ],
      },
      ctx(),
    );
    expect(result?.status).toBe('applied');
    expect(JSON.parse(system.git(['show', 'main:board/log.json'], system.remoteDir))).toEqual({
      entries: 'kaputt',
    });
  });

  test('pull request mode puts board file and log on the pull request branch, main stays untouched', async () => {
    const system = seed();
    const connector = connectorFor(system, { writeMode: 'pull_request' });
    const boardId = 'board/projects/alpha.json';
    const head = system.remoteHead();
    const page = await connector.pull({ boardId, cursor: null, since: null }, ctx());
    await connector.push!(
      {
        boardId,
        changes: [
          {
            idempotencyKey: 'k1',
            op: 'update',
            externalId: 'a-1',
            baseVersion: page.items[0]!.version,
            fields: { role: 'done' },
          },
        ],
      },
      ctx(),
    );
    expect(system.remoteHead()).toBe(head);
    const branch = system.pushLog().at(-1)![2].replace('refs/heads/', '');
    expect(branch).toMatch(/^runlane\/sync\//);
    const log = JSON.parse(system.git(['show', `${branch}:board/log.json`], system.remoteDir));
    expect(log.entries).toHaveLength(1);
  });
});
