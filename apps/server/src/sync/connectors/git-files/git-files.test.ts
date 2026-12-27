import { afterAll, describe, expect, it } from 'vitest';
import type {
  Change,
  ChangeResult,
  Connector,
  ConnectorContext,
  ProbeState,
} from '@runlane/sync-sdk';
import { SyncError } from '@runlane/sync-sdk';
import { runConnectorContract } from '@runlane/sync-sdk/conformance';
import { gitFilesConfigSchema, globToRegExp, staticPrefix } from './config.ts';
import { createGitFilesConnector, pullRequestBranch } from './connector.ts';
import { GitFilesTestSystem } from './test-system.ts';
import { parseDocument, serializeDocument } from './document.ts';
import { createGitCliRemoteFactory } from './git-cli.ts';

const REPOSITORY = { provider: 'github', owner: 'example', name: 'boards' } as const;

const BASE_CONFIG = {
  repository: REPOSITORY,
  mapping: { fields: { title: 'title', status: 'column', text: 'text', wer: 'wer' } },
  protected: ['wer'],
};

const ctx = (signal = new AbortController().signal): ConnectorContext => ({
  fetch: () => Promise.reject(new Error('no network')),
  credentials: { token: 'test-token-value-1234' },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: () => new Date('2026-06-01T00:00:00.000Z'),
  signal,
});

const disposables: GitFilesTestSystem[] = [];
afterAll(() => {
  for (const system of disposables) system.dispose();
});

function build(config: Record<string, unknown>): {
  connector: Connector;
  system: GitFilesTestSystem;
} {
  let system: GitFilesTestSystem | null = null;
  const connector = createGitFilesConnector(
    { remote: (c, credentials) => system!.remoteFactory(c, credentials) },
    config,
  );
  system = new GitFilesTestSystem(gitFilesConfigSchema.parse(config));
  disposables.push(system);
  return { connector, system };
}

describe('git-files connector contract (direct write mode)', () => {
  runConnectorContract((config) => build(config as Record<string, unknown>), {
    config: { ...BASE_CONFIG, writeMode: 'direct' },
    reportsDeletions: true,
  });
});

async function pullAll(connector: Connector, boardId: string) {
  const items = [];
  let cursor: string | null = null;
  do {
    const page = await connector.pull({ boardId, cursor, since: null }, ctx());
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

const update = (
  key: string,
  externalId: string,
  baseVersion: string,
  fields: Change['fields'],
): Change => ({
  idempotencyKey: key,
  op: 'update',
  externalId,
  baseVersion,
  fields,
});

async function setup(extra: Record<string, unknown> = {}) {
  const { connector, system } = build({ ...BASE_CONFIG, writeMode: 'direct', ...extra });
  const [board] = system.seedBoards(1);
  const [a, b] = system.seedItems(board!, 2);
  const items = await pullAll(connector, board!);
  return { connector, system, board: board!, a: a!, b: b!, items };
}

const version = (items: { externalId: string; version: string }[], id: string) =>
  items.find((i) => i.externalId === id)!.version;

describe('writing', () => {
  it('patches only the field of one card and keeps formatting', async () => {
    const { connector, system, board, a, items } = await setup();
    system.writeFile(
      board,
      '{\n    "title": "Demo",\n    "columns": [{"id":"open","title":"Open"}],\n    "cards": [\n        {"id": "x1", "column": "open", "title": "One"},\n        {"id": "x2", "column": "open", "title": "Two"}\n    ]\n}\n',
    );
    void a;
    void items;
    const fresh = await pullAll(connector, board);
    const [result] = await connector.push!(
      { boardId: board, changes: [update('k1', 'x1', version(fresh, 'x1'), { title: 'Changed' })] },
      ctx(),
    );
    expect(result?.status).toBe('applied');
    const text = system.git(['show', 'main:' + board], system.remoteDir);
    // Everything but the one value stays as it was written, line by line.
    expect(text).toBe(
      '{\n    "title": "Demo",\n    "columns": [{"id":"open","title":"Open"}],\n    "cards": [\n        {"id": "x1", "column": "open", "title": "Changed"},\n        {"id": "x2", "column": "open", "title": "Two"}\n    ]\n}\n',
    );
    expect(serializeDocument(parseDocument(text, { keepLayout: true }))).toBe(text);
  });

  it('keeps a concurrent foreign change of ANOTHER card in the same file', async () => {
    const { connector, system, board, a, b, items } = await setup();
    system.foreignEdit(board, (doc) => {
      doc.cards.find((c) => c['id'] === b)!['title'] = 'Foreign title';
    });
    const [result] = await connector.push!(
      { boardId: board, changes: [update('k1', a, version(items, a), { title: 'Mine' })] },
      ctx(),
    );
    expect(result?.status).toBe('applied');
    const doc = system.readDoc(board);
    expect(doc.cards.find((c) => c['id'] === a)!['title']).toBe('Mine');
    expect(doc.cards.find((c) => c['id'] === b)!['title']).toBe('Foreign title');
  });

  it('survives a foreign commit landing between commit and push (one retry) without loss or force', async () => {
    const { connector, system, board, a, b, items } = await setup();
    system.beforePush = () =>
      system.foreignEdit(board, (doc) => {
        doc.cards.find((c) => c['id'] === b)!['title'] = 'Raced';
      });
    const [result] = await connector.push!(
      { boardId: board, changes: [update('k1', a, version(items, a), { title: 'Mine' })] },
      ctx(),
    );
    expect(result?.status).toBe('applied');
    const doc = system.readDoc(board);
    expect(doc.cards.find((c) => c['id'] === a)!['title']).toBe('Mine');
    expect(doc.cards.find((c) => c['id'] === b)!['title']).toBe('Raced');
  });

  it('answers a foreign change of the SAME card with conflict and writes nothing', async () => {
    const { connector, system, board, a, items } = await setup();
    system.foreignEdit(board, (doc) => {
      doc.cards.find((c) => c['id'] === a)!['title'] = 'Foreign';
    });
    const head = system.remoteHead();
    const [result] = await connector.push!(
      { boardId: board, changes: [update('k1', a, version(items, a), { title: 'Mine' })] },
      ctx(),
    );
    expect(result).toMatchObject({ status: 'conflict', code: 'version_mismatch' });
    expect(system.remoteHead()).toBe(head);
    expect(system.readDoc(board).cards.find((c) => c['id'] === a)!['title']).toBe('Foreign');
  });

  it('gives up with conflict if the branch keeps moving, and never forces', async () => {
    const { connector, system, board, a, items } = await setup();
    let times = 0;
    const race = () => {
      times += 1;
      system.foreignEdit(board, (doc) => {
        doc.cards.push({ id: `race${times}`, column: 'open', title: 'r' });
      });
      if (times < 2) system.beforePush = race;
    };
    system.beforePush = race;
    const [result] = await connector.push!(
      { boardId: board, changes: [update('k1', a, version(items, a), { title: 'Mine' })] },
      ctx(),
    );
    expect(result?.status).toBe('conflict');
    expect(system.readDoc(board).cards.find((c) => c['id'] === a)!['title']).not.toBe('Mine');
    // Every ref update the remote saw was a fast-forward.
    for (const [old, next] of system.pushLog()) {
      if (/^0+$/.test(old)) continue;
      expect(system.isAncestor(old, next)).toBe(true);
    }
  });

  it('never writes protected or unmapped fields, nor the card id', async () => {
    const { connector, system, board, a, items } = await setup();
    const head = system.remoteHead();
    const results: ChangeResult[] = await connector.push!(
      {
        boardId: board,
        changes: [
          update('p1', a, version(items, a), { wer: 'Claude' }),
          update('p2', a, version(items, a), { nope: 'x' }),
        ],
      },
      ctx(),
    );
    expect(results.map((r) => (r.status === 'rejected' ? r.code : r.status))).toEqual([
      'field_not_writable',
      'field_not_writable',
    ]);
    expect(system.remoteHead()).toBe(head);
    expect(connector.describe().fields.find((f) => f.key === 'wer')?.writable).toBe(false);
  });

  it('writes through a pull request branch by default, without touching the base branch', async () => {
    const { connector, system, board, a, items } = await setup({ writeMode: 'pull_request' });
    const head = system.remoteHead();
    const [result] = await connector.push!(
      { boardId: board, changes: [update('k1', a, version(items, a), { title: 'Via PR' })] },
      ctx(),
    );
    expect(result?.status).toBe('applied');
    expect(system.remoteHead()).toBe(head);
    const branch = pullRequestBranch(board);
    expect(branch).toMatch(/^runlane\/sync\//);
    expect(system.remoteHead(branch)).not.toBeNull();
    expect(system.provider.pulls).toHaveLength(1);
    expect(system.provider.pulls[0]).toMatchObject({ head: branch, base: 'main' });
    // A second change updates the same branch and the same pull request.
    const [second] = await connector.push!(
      { boardId: board, changes: [update('k2', a, version(items, a), { text: 'More' })] },
      ctx(),
    );
    expect(second?.status).toBe('applied');
    expect(system.provider.pulls).toHaveLength(1);
    const log = system.pushLog().filter(([, , ref]) => ref === `refs/heads/${branch}`);
    expect(log).toHaveLength(2);
    expect(system.isAncestor(log[0]![1], log[1]![1])).toBe(true);
    // The author is the configured default identity.
    const author = system.git(['log', '-1', '--format=%an <%ae>', branch], system.remoteDir).trim();
    expect(author).toBe('Runlane <noreply@runlane.invalid>');
  });

  it('starts a new pull request branch from the base after the old one was merged', async () => {
    const { connector, system, board, a, items } = await setup({ writeMode: 'pull_request' });
    await connector.push!(
      { boardId: board, changes: [update('k1', a, version(items, a), { title: 'One' })] },
      ctx(),
    );
    const branch = pullRequestBranch(board);
    // "Merge": the base branch takes over the branch tip.
    system.git(['fetch', '--quiet', 'origin', branch], system.workDir);
    system.git(['merge', '--quiet', '--ff-only', 'FETCH_HEAD'], system.workDir);
    system.git(['push', '--quiet', 'origin', 'main'], system.workDir);
    system.provider.pulls[0]!.state = 'merged';
    const fresh = await pullAll(connector, board);
    const [result] = await connector.push!(
      { boardId: board, changes: [update('k2', a, version(fresh, a), { title: 'Two' })] },
      ctx(),
    );
    expect(result?.status).toBe('applied');
    expect(system.provider.pulls).toHaveLength(2);
    expect(system.isAncestor(system.remoteHead('main')!, system.remoteHead(branch)!)).toBe(true);
  });
});

describe('reading', () => {
  it('lists every file that matches the pattern as a board and ignores others', async () => {
    const { connector, system } = build({ ...BASE_CONFIG, pathPattern: 'board/projects/*.json' });
    const [one] = system.seedBoards(2);
    system.writeFile('board/overview.json', '{"title":"Overview"}\n');
    system.writeFile('board/projects/nested/deep.json', '{"title":"Deep","cards":[]}\n');
    const page = await connector.listBoards({ cursor: null }, ctx());
    expect(page.boards.map((b) => b.boardId)).toContain(one);
    expect(page.boards).toHaveLength(2);
    expect(page.boards[0]?.columns?.map((c) => c.id)).toEqual(['open', 'done']);
    expect(page.boards[0]?.name).toBe('Board 1');
  });

  it('stops only the broken board: invalid JSON gives invalid_config for that board', async () => {
    const { connector, system } = build(BASE_CONFIG);
    const [good] = system.seedBoards(1);
    system.seedItems(good!, 1);
    system.writeFile('board/projects/broken.json', '{ not json');
    const page = await connector.listBoards({ cursor: null }, ctx());
    expect(page.boards.map((b) => b.boardId).sort()).toEqual(
      [good, 'board/projects/broken.json'].sort(),
    );
    const error = await connector
      .pull({ boardId: 'board/projects/broken.json', cursor: null, since: null }, ctx())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncError);
    expect((error as SyncError).kind).toBe('invalid_config');
    expect((await pullAll(connector, good!)).length).toBe(1);
  });

  it('refuses files above 2 MiB without reading them', async () => {
    const { connector, system } = build(BASE_CONFIG);
    system.writeFile(
      'board/projects/huge.json',
      JSON.stringify({ title: 'Huge', cards: [], pad: 'x'.repeat(2 * 1024 * 1024 + 10) }),
    );
    const error = await connector
      .pull({ boardId: 'board/projects/huge.json', cursor: null, since: null }, ctx())
      .catch((e: unknown) => e);
    expect((error as SyncError).kind).toBe('permanent');
  });

  it('skips duplicate card ids and cards without id, but refuses a missing card list as invalid_config', async () => {
    const { connector, system } = build(BASE_CONFIG);
    system.writeFile(
      'board/projects/dup.json',
      '{"cards":[{"id":"a","title":"first"},{"id":"a","title":"second"},{"title":"none"}]}\n',
    );
    system.writeFile('board/projects/nocards.json', '{"title":"x"}\n');
    const page = await connector.pull(
      { boardId: 'board/projects/dup.json', cursor: null, since: null },
      ctx(),
    );
    expect(page.items.map((i) => [i.externalId, i.fields['title']])).toEqual([['a', 'first']]);
    expect(page.skipped).toBe(2);
    const error = await connector
      .pull({ boardId: 'board/projects/nocards.json', cursor: null, since: null }, ctx())
      .catch((e: unknown) => e);
    expect((error as SyncError).kind).toBe('invalid_config');
  });

  it('makes a card version depend on that card only', async () => {
    const { connector, system, board, a, b, items } = await setup();
    system.foreignEdit(board, (doc) => {
      doc.cards.find((c) => c['id'] === b)!['title'] = 'Other';
    });
    const after = await pullAll(connector, board);
    expect(version(after, a)).toBe(version(items, a));
    expect(version(after, b)).not.toBe(version(items, b));
  });

  it('refuses a request without a token with unauthorized', async () => {
    const { connector } = build(BASE_CONFIG);
    const error = await connector
      .listBoards({ cursor: null }, { ...ctx(), credentials: {} })
      .catch((e: unknown) => e);
    expect((error as SyncError).kind).toBe('unauthorized');
  });
});

describe('configuration', () => {
  it('exports a JSON schema and applies defaults (pull request mode, safe identity)', () => {
    const connector = createGitFilesConnector(
      {
        remote: () => {
          throw new Error('unused');
        },
      },
      { repository: REPOSITORY },
    );
    const schema = connector.describe().configJsonSchema as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(
      expect.arrayContaining([
        'repository',
        'branch',
        'pathPattern',
        'format',
        'mapping',
        'writeMode',
        'author',
      ]),
    );
    const parsed = gitFilesConfigSchema.parse({ repository: REPOSITORY });
    expect(parsed.writeMode).toBe('pull_request');
    expect(parsed.author).toEqual({ name: 'Runlane', email: 'noreply@runlane.invalid' });
    expect(parsed.mapping.cards).toBe('cards[]');
  });

  it('rejects unsafe values', () => {
    const bad = (patch: Record<string, unknown>) =>
      gitFilesConfigSchema.safeParse({ repository: REPOSITORY, ...patch }).success;
    expect(bad({ pathPattern: '../secret/*.json' })).toBe(false);
    expect(bad({ pathPattern: '/abs/*.json' })).toBe(false);
    expect(bad({ branch: '--upload-pack=x' })).toBe(false);
    expect(bad({ branch: 'a..b' })).toBe(false);
    expect(bad({ format: 'yaml' })).toBe(false);
    expect(bad({ mapping: { cards: 'cards' } })).toBe(false);
    expect(bad({ mapping: { fields: { title: '__proto__.x' } } })).toBe(false);
    expect(bad({ mapping: { fields: { title: 'a b' } } })).toBe(false);
    expect(bad({ extra: true })).toBe(false);
    expect(bad({ branch: 'main' })).toBe(true);
  });

  it('turns globs into patterns', () => {
    const re = globToRegExp('board/projects/*.json');
    expect(re.test('board/projects/a.json')).toBe(true);
    expect(re.test('board/projects/x/a.json')).toBe(false);
    expect(globToRegExp('board/**/*.json').test('board/a/b/c.json')).toBe(true);
    expect(globToRegExp('a?.json').test('ab.json')).toBe(true);
    expect(staticPrefix('board/projects/*.json')).toBe('board/projects/');
    expect(staticPrefix('*.json')).toBe('');
  });

  it('refuses a server address with credentials through the production factory', () => {
    const factory = createGitCliRemoteFactory({ dataDir: '/nonexistent' });
    const config = gitFilesConfigSchema.parse({
      repository: {
        provider: 'gitea',
        owner: 'a',
        name: 'b',
        baseUrl: 'https://user:pw@host.example',
      },
    });
    expect(() => factory(config, { token: 'x' })).toThrowError(SyncError);
  });
});

describe('removed cards', () => {
  it('are reported as deleted on the next pull, also with a `since` hint, and only once present again they are live', async () => {
    const { connector, system, board, a, b } = await setup();
    system.deleteItem(board, a);
    const since = new Date(Date.now() - 60_000).toISOString();
    const page = await connector.pull({ boardId: board, cursor: null, since }, ctx());
    const gone = page.items.filter((i) => i.deleted);
    expect(gone.map((i) => i.externalId)).toEqual([a]);
    expect(page.items.find((i) => i.externalId === b)?.deleted).toBeUndefined();
    // The file itself is never changed by a pull.
    expect(system.itemCount(board)).toBe(1);

    // The same id back in the file is live again, not deleted.
    system.foreignEdit(board, (doc) => {
      doc.cards.push({ id: a, column: 'open', title: 'Back', text: '' });
    });
    const again = await pullAll(connector, board);
    expect(again.find((i) => i.externalId === a)?.deleted).toBeUndefined();
  });
});

const COCKPIT = 'board/projects/demo.json';
const cockpitBoard = (cards: unknown[]) =>
  `${JSON.stringify(
    {
      title: 'Demo',
      columns: [
        { id: 'plan', title: 'Strategie' },
        { id: 'bugs', title: 'Bugs' },
        { id: 'done', title: 'Erledigt' },
      ],
      cards,
    },
    null,
    2,
  )}\n`;

async function cockpit(extra: Record<string, unknown> = {}) {
  const { connector, system } = build({
    repository: REPOSITORY,
    preset: 'personal-cockpit',
    writeMode: 'direct',
    ...extra,
  });
  system.writeFile(COCKPIT, cockpitBoard([{ id: 'c1', column: 'bugs', title: 'Eins' }]));
  const pull = async () =>
    await connector.pull({ boardId: COCKPIT, cursor: null, since: null }, ctx());
  const send = async (change: Omit<Change, 'baseVersion' | 'externalId'>) => {
    const item = (await pull()).items.find((i) => i.externalId === 'c1' && !i.deleted);
    const [result] = await connector.push!(
      {
        boardId: COCKPIT,
        changes: [{ ...change, externalId: 'c1', baseVersion: item?.version ?? null }],
      },
      ctx(),
    );
    return result!;
  };
  return { connector, system, pull, send };
}

describe('writing back to where a card came from', () => {
  it('returns a reopened card to the column it stood in before, not to the first fitting one', async () => {
    const { system, send } = await cockpit();
    await send({ idempotencyKey: 'done', op: 'update', fields: { role: 'done' } });
    expect(system.readDoc(COCKPIT).cards[0]!['column']).toBe('done');
    await send({ idempotencyKey: 'open', op: 'update', fields: { role: 'todo' } });
    expect(system.readDoc(COCKPIT).cards[0]!['column']).toBe('bugs');
  });

  it('takes a card out of the file on a delete, and again without a second commit', async () => {
    const { connector, system, send } = await cockpit();
    expect(connector.describe().capabilities).toContain('delete');
    const result = await send({ idempotencyKey: 'del', op: 'delete', fields: {} });
    expect(result.status).toBe('applied');
    expect(system.readDoc(COCKPIT).cards).toEqual([]);
    const pushes = system.pushLog().length;
    expect((await send({ idempotencyKey: 'del', op: 'delete', fields: {} })).status).toBe(
      'applied',
    );
    expect(system.pushLog()).toHaveLength(pushes);
  });

  it('lists every card or names the unreadable ones; entries without an ID do not count', async () => {
    const { system, pull } = await cockpit();
    expect(await pull()).toMatchObject({ complete: true });
    system.writeFile(
      COCKPIT,
      cockpitBoard([
        { column: 'bugs', title: 'ohne Kennung' },
        { id: 'c1', column: 'bugs', title: 'Eins' },
        { id: 'big', column: 'bugs', title: 'x'.repeat(70_000) },
      ]),
    );
    const page = await pull();
    expect(page).toMatchObject({ complete: true, skipped: 2, unreadable: ['big'] });
    expect(page.items.map((i) => i.externalId)).toEqual(['c1']);
  });

  it('leaves the column alone if the card would not read back with the status sent', async () => {
    const { system, send, pull } = await cockpit();
    // A card with a date is postponed whatever column it stands in.
    system.writeFile(
      COCKPIT,
      cockpitBoard([{ id: 'c1', column: 'bugs', title: 'Eins', wann: 'später' }]),
    );
    const pushes = system.pushLog().length;
    const result = await send({ idempotencyKey: 'todo', op: 'update', fields: { role: 'todo' } });
    expect(result).toMatchObject({ status: 'applied', skipped: ['role'] });
    const other = await send({ idempotencyKey: 'wait', op: 'update', fields: { role: 'waiting' } });
    expect(other).toMatchObject({ status: 'applied', skipped: ['role'] });
    expect(system.pushLog()).toHaveLength(pushes);
    expect(system.readDoc(COCKPIT).cards[0]!['column']).toBe('bugs');
    expect((await pull()).items[0]!.fields['role']).toBe('backlog');
    // Done wins over the date: that move is written.
    const done = await send({ idempotencyKey: 'done', op: 'update', fields: { role: 'done' } });
    expect(done).not.toHaveProperty('skipped');
    expect(system.readDoc(COCKPIT).cards[0]!['column']).toBe('done');
  });

  it('sees a sync branch and a closed pull request when probing, asking for its state sparingly', async () => {
    const { connector, system, send } = await cockpit({ writeMode: 'pull_request' });
    let now = Date.parse('2026-06-01T00:00:00.000Z');
    const probe = async () =>
      (await connector.probe!({ ...ctx(), now: () => new Date(now) })) as ProbeState;
    const quiet = await probe();
    await send({ idempotencyKey: 'a', op: 'update', fields: { role: 'done' } });
    const open = await probe();
    expect(open.boards![COCKPIT]).not.toBe(quiet.boards![COCKPIT]);
    expect(open.revision).not.toBe(quiet.revision);

    const latest = system.provider.latestPullRequest!.bind(system.provider);
    let asked = 0;
    system.provider.latestPullRequest = (repo, head) => {
      asked += 1;
      return latest(repo, head);
    };
    system.provider.close(1);
    now += 30_000;
    expect(await probe()).toEqual(open);
    expect(asked).toBe(0);
    now += 31_000;
    const closed = await probe();
    expect(closed.boards![COCKPIT]).not.toBe(open.boards![COCKPIT]);
    expect(closed.revision).not.toBe(open.revision);
    now += 600_000;
    expect(await probe()).toEqual(closed);
    expect(asked).toBe(1);
  });

  it('reports a change that waits in a pull request, and one that was closed without merging', async () => {
    const { connector, system, pull, send } = await cockpit({ writeMode: 'pull_request' });
    const reviewOf = async () => (await pull()).items.find((i) => i.externalId === 'c1')?.review;
    expect(await reviewOf()).toBeUndefined();
    expect(system.provider.pulls).toHaveLength(0);

    await send({ idempotencyKey: 'a', op: 'update', fields: { role: 'done' } });
    expect(await reviewOf()).toMatchObject({ state: 'open', url: system.provider.pulls[0]!.url });

    system.provider.close(1);
    expect(await reviewOf()).toMatchObject({ state: 'closed' });

    // A later change goes to a new branch; what was turned down is not proposed again.
    system.foreignEdit(COCKPIT, (doc) => {
      doc.cards.push({ id: 'c2', column: 'bugs', title: 'Zwei' });
    });
    const second = (await pull()).items.find((i) => i.externalId === 'c2')!;
    await connector.push!(
      {
        boardId: COCKPIT,
        changes: [update('b', 'c2', second.version, { role: 'done' })],
      },
      ctx(),
    );
    expect(system.provider.pulls.map((p) => p.state)).toEqual(['closed', 'open']);
    const branch = system.provider.pulls[1]!.head;
    expect(branch).not.toBe(system.provider.pulls[0]!.head);
    const proposed = JSON.parse(system.git(['show', `${branch}:${COCKPIT}`], system.remoteDir));
    expect(proposed.cards.map((c: { column: string }) => c.column)).toEqual(['bugs', 'done']);
    const items = (await pull()).items;
    expect(items.map((i) => i.review?.state)).toEqual(['closed', 'open']);
  });

  it('names the state of every board in the probe and marks its own writes', async () => {
    const { connector, system, send } = await cockpit();
    system.writeFile('board/projects/other.json', cockpitBoard([]));
    const probe = async () => {
      const state = await connector.probe!(ctx());
      if (!state || typeof state === 'string') throw new Error('expected board states');
      return state;
    };
    const before = await probe();
    expect(Object.keys(before.boards!)).toEqual([COCKPIT, 'board/projects/other.json']);
    const sent = await send({ idempotencyKey: 'x', op: 'update', fields: { role: 'done' } });
    expect(sent.status).toBe('applied');
    const after = await probe();
    expect(after.boards!['board/projects/other.json']).toBe(
      before.boards!['board/projects/other.json'],
    );
    expect(after.boards![COCKPIT]).not.toBe(before.boards![COCKPIT]);
    expect(after.own![COCKPIT]).toContain(before.boards![COCKPIT]);
    system.foreignEdit(COCKPIT, (doc) => {
      doc.cards[0]!['title'] = 'Fremd';
    });
    expect((await probe()).own![COCKPIT]).toBeUndefined();
  });
});
