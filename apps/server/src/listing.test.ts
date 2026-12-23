/** HD-5: SQL filters, visibility and cursor paging of the card and run lists, on a large synthetic set. */
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { SESSION_COOKIE } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { runService } from './runs/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

const SLUGS = ['alpha', 'bravo', 'charlie', 'delta'];
const CARDS = 10_000;
const RUNS_PER_CARD = 10;
/** A generous regression net, not a benchmark. */
const LIMIT_MS = 500;
const STATUSES = ['succeeded', 'failed', 'queued', 'running'];

let app: FastifyInstance;
let owner: Record<string, string>;
let member: Record<string, string>;
let boundToken: { authorization: string };
const projectIds: Record<string, string> = {};

/** Card ids are valid ULIDs so that `card_id=` passes validation. */
const cardId = (i: number) => '01' + String(i).padStart(24, '0');

type Row = { id: string; card?: { ref: string }; project_id?: string; ref?: string };

async function get(url: string, auth: object = { cookies: owner }) {
  const started = performance.now();
  const response = await app.inject({ url, ...auth });
  return { response, ms: performance.now() - started, body: response.json() };
}

/** Follows `next_cursor` to the end. */
async function walk(url: string, key: 'runs' | 'cards', auth: object = { cookies: owner }) {
  const items: Row[] = [];
  let cursor: string | null = null;
  do {
    const { body } = await get(url + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), auth);
    items.push(...(body[key] as Row[]));
    cursor = body.next_cursor as string | null;
  } while (cursor);
  return items;
}

beforeAll(async () => {
  app = await createTestApp();
  owner = await loginOwner(app);
  // The synthetic open runs have no runner. A tick would give up tens of thousands of them, one by one.
  runService(app.ctx).sweep = () => {};
  const sqlite = app.ctx.db.$client;
  const columnOf: Record<string, string> = {};
  for (const slug of SLUGS) {
    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies: owner,
      payload: { slug, name: slug },
    });
    projectIds[slug] = created.json().project.id;
    columnOf[slug] = created.json().columns[0].id;
  }
  const now = new Date().toISOString();
  const insertCard = sqlite.prepare(
    `INSERT INTO cards (id, created_at, updated_at, project_id, column_id, number, title, body, sort, labels)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertRun = sqlite.prepare(
    `INSERT INTO runs (id, created_at, updated_at, card_id, attempt, status, executor, prompt)
     VALUES (?, ?, ?, ?, ?, ?, 'fake', 'synthetic prompt')`,
  );
  const insertEvent = sqlite.prepare(
    `INSERT INTO run_events (id, created_at, updated_at, run_id, seq, type, payload)
     VALUES (?, ?, ?, ?, 0, 'message', ?)`,
  );
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  sqlite.transaction(() => {
    for (let i = 0; i < CARDS; i += 1) {
      const slug = SLUGS[i % SLUGS.length]!;
      const labels = i % 100 === 0 ? '["bug"]' : '[]';
      insertCard.run(
        cardId(i),
        now,
        now,
        projectIds[slug],
        columnOf[slug],
        Math.floor(i / SLUGS.length) + 1,
        i === 7 ? 'Special 100%_title' : 'Card ' + i,
        i % 1000 === 3 ? 'needle-in-body' : '',
        'a' + pad(i, 8),
        labels,
      );
      for (let attempt = 1; attempt <= RUNS_PER_CARD; attempt += 1) {
        const n = i * RUNS_PER_CARD + attempt;
        const id = 'r' + pad(n, 9);
        insertRun.run(id, now, now, cardId(i), attempt, STATUSES[n % STATUSES.length]);
        insertEvent.run(
          'e' + pad(n, 9),
          now,
          now,
          id,
          JSON.stringify({ role: 'agent', text: n === 15 ? 'rare-marker-text' : 'working' }),
        );
      }
    }
  })();
  // A restricted member of the first project and a token bound to the second.
  const user = app.ctx.repos.users.create({
    role: 'member',
    email: 'member@example.org',
    name: 'synthetic member',
    password_hash: 'unused',
    passkeys: [],
  });
  app.ctx.repos.access.members.create({
    user_id: user.id,
    project_id: projectIds['alpha']!,
    role: 'viewer',
  });
  app.ctx.repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken('synthetic-listing-session'),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  member = { [SESSION_COOKIE]: 'synthetic-listing-session' };
  const token = await app.inject({
    method: 'POST',
    url: '/api/api-tokens',
    cookies: owner,
    payload: { name: 'synthetic-bound', scopes: ['api:read'], project_id: projectIds['bravo'] },
  });
  boundToken = { authorization: 'Bearer ' + (token.json().secret as string) };
}, 120_000);
afterAll(() => app.close(), 30_000);
// Walking whole lists takes seconds, much more while other suites run in parallel.
vi.setConfig({ testTimeout: 120_000 });

describe('speed on 10 000 cards and 100 000 runs', () => {
  test.each([
    ['runs, first page', '/api/runs'],
    ['runs, project filter', '/api/runs?project_id=PROJECT'],
    ['runs, status filter', '/api/runs?status=failed&limit=200'],
    ['runs, search for a reference', '/api/runs?q=delta-1'],
    ['runs, search for a message', '/api/runs?q=rare-marker'],
    ['runs, search without a hit', '/api/runs?q=nothing-matches-this'],
    ['cards, first page', '/api/cards'],
    ['cards, search', '/api/cards?q=needle-in'],
    ['cards, label', '/api/cards?label=bug&limit=200'],
  ])('%s stays under the limit', async (_name, url) => {
    const { response, ms } = await get(url.replace('PROJECT', projectIds['alpha']!));
    expect(response.statusCode).toBe(200);
    expect(ms).toBeLessThan(LIMIT_MS);
  });

  test('a restricted member is just as fast', async () => {
    for (const url of ['/api/runs', '/api/cards', '/api/runs?q=rare-marker', '/api/cards?q=Card']) {
      const { response, ms } = await get(url, { cookies: member });
      expect(response.statusCode).toBe(200);
      expect(ms).toBeLessThan(LIMIT_MS);
    }
  });
});

describe('paging', () => {
  test('default 50, cap 200, newest run first, cursor ends with null', async () => {
    const first = (await get('/api/runs')).body;
    expect(first.runs).toHaveLength(50);
    expect(first.runs[0].id).toBe('r' + String(CARDS * RUNS_PER_CARD).padStart(9, '0'));
    expect(first.next_cursor).toEqual(expect.any(String));
    expect((await get('/api/runs?limit=201')).response.statusCode).toBe(400);
    expect((await get('/api/cards?limit=0')).response.statusCode).toBe(400);
    const all = await walk('/api/runs?limit=200&project_id=' + projectIds['delta'], 'runs');
    expect(all).toHaveLength((CARDS / SLUGS.length) * RUNS_PER_CARD);
    expect(new Set(all.map((r) => r.id)).size).toBe(all.length);
    expect([...all].sort((a, b) => (a.id < b.id ? 1 : -1))).toEqual(all);
  });

  test('cards come in a stable order without gaps or repeats', async () => {
    const all = await walk('/api/cards?limit=200', 'cards');
    expect(all).toHaveLength(CARDS);
    expect(new Set(all.map((c) => c.id)).size).toBe(CARDS);
    expect(all.map((c) => c.id)).toEqual(all.map((c) => c.id).sort());
    expect(all[0]).toMatchObject({ ref: 'ALPHA-1' });
    const last = (
      await get('/api/cards?limit=200&cursor=' + (await get('/api/cards')).body.next_cursor)
    ).body;
    expect(last.cards).toHaveLength(200);
  });

  test('an unusable cursor is a 400, not a crash', async () => {
    for (const url of [
      '/api/runs?cursor=%%%',
      '/api/runs?cursor=e30',
      '/api/cards?cursor=WyJhIl0',
    ]) {
      const { response, body } = await get(url);
      expect(response.statusCode).toBe(400);
      expect(body.error.code).toBe('board.invalid_cursor');
    }
  });
});

describe('filters', () => {
  test('search treats wildcards literally and matches reference, title, body and messages', async () => {
    expect((await get('/api/cards?q=100%25_title')).body.cards.map((c: Row) => c.ref)).toEqual([
      'DELTA-2',
    ]);
    expect(
      (await get('/api/cards?q=%25')).body.cards.map((c: { title: string }) => c.title),
    ).toEqual(['Special 100%_title']);
    expect((await get('/api/cards?q=ALPHA-1')).body.cards[0].ref).toBe('ALPHA-1');
    expect((await walk('/api/cards?q=needle-in-body&limit=200', 'cards')).length).toBe(10);
    expect((await get('/api/runs?q=rare-marker')).body.runs.map((r: Row) => r.id)).toEqual([
      'r000000015',
    ]);
    expect((await get('/api/cards?q=' + 'x'.repeat(201))).response.statusCode).toBe(400);
  });

  test('status, label, role and card filters combine', async () => {
    const failed = await walk(
      '/api/runs?status=failed&limit=200&project_id=' + projectIds['bravo'],
      'runs',
    );
    let expected = 0;
    for (let n = 1; n <= CARDS * RUNS_PER_CARD; n += 1)
      if (Math.floor((n - 1) / RUNS_PER_CARD) % SLUGS.length === 1 && STATUSES[n % 4] === 'failed')
        expected += 1;
    expect(failed.length).toBe(expected);
    expect(failed.every((r) => r.card?.ref.startsWith('BRAVO-'))).toBe(true);
    expect((await walk('/api/cards?label=bug&limit=200', 'cards')).length).toBe(CARDS / 100);
    expect((await get('/api/cards?label=bug&label=other')).body.cards).toEqual([]);
    expect((await get('/api/cards?role=waiting')).body.cards).toEqual([]);
    const one = (await get('/api/runs?card_id=' + cardId(10))).body.runs as Row[];
    expect(one).toHaveLength(RUNS_PER_CARD);
  });

  test('cards of an archived project are left out', async () => {
    app.ctx.repos.projects.update(projectIds['charlie']!, { archived: true });
    try {
      const all = await walk('/api/cards?limit=200', 'cards');
      expect(all).toHaveLength((CARDS / SLUGS.length) * 3);
    } finally {
      app.ctx.repos.projects.update(projectIds['charlie']!, { archived: false });
    }
  });
});

describe('visibility never leaks another project', () => {
  test('a member only sees their project, also through search, cursor and filters', async () => {
    const own = (CARDS / SLUGS.length) * RUNS_PER_CARD;
    const runs = await walk('/api/runs?limit=200', 'runs', { cookies: member });
    expect(runs).toHaveLength(own);
    expect(runs.every((r) => r.card?.ref.startsWith('ALPHA-'))).toBe(true);
    const cards = await walk('/api/cards?limit=200', 'cards', { cookies: member });
    expect(cards).toHaveLength(CARDS / SLUGS.length);
    expect(cards.every((c) => c.ref?.startsWith('ALPHA-'))).toBe(true);
    // Other projects: explicit filter, search hit in another project, forged cursor.
    expect(
      (await get('/api/runs?project_id=' + projectIds['bravo'], { cookies: member })).body.runs,
    ).toEqual([]);
    expect((await get('/api/cards?q=BRAVO-1', { cookies: member })).body.cards).toEqual([]);
    expect((await get('/api/runs?q=rare-marker', { cookies: member })).body.runs).toEqual([]);
    const forged = Buffer.from(JSON.stringify(['r999999999'])).toString('base64url');
    const after = (await get('/api/runs?limit=200&cursor=' + forged, { cookies: member })).body;
    expect(after.runs.every((r: Row) => r.card?.ref.startsWith('ALPHA-'))).toBe(true);
  });

  test('a member without any project sees nothing', async () => {
    app.ctx.repos.access.members.delete(
      app.ctx.repos.access.projects(
        app.ctx.repos.users.list().find((u) => u.email === 'member@example.org')!.id,
      )[0]!.id,
    );
    try {
      expect((await get('/api/runs', { cookies: member })).body).toEqual({
        runs: [],
        next_cursor: null,
      });
      expect((await get('/api/cards', { cookies: member })).body).toEqual({
        cards: [],
        next_cursor: null,
      });
    } finally {
      app.ctx.repos.access.members.create({
        user_id: app.ctx.repos.users.list().find((u) => u.email === 'member@example.org')!.id,
        project_id: projectIds['alpha']!,
        role: 'viewer',
      });
    }
  });

  test('a project-bound token only sees its project', async () => {
    const runs = await walk('/api/runs?limit=200', 'runs', { headers: boundToken });
    expect(runs.length).toBe((CARDS / SLUGS.length) * RUNS_PER_CARD);
    expect(runs.every((r) => r.card?.ref.startsWith('BRAVO-'))).toBe(true);
    const cards = await walk('/api/cards?limit=200', 'cards', { headers: boundToken });
    expect(cards.every((c) => c.ref?.startsWith('BRAVO-'))).toBe(true);
  });
});

describe('indexes', () => {
  const plan = (sql: string, ...params: unknown[]) =>
    app.ctx.db.$client
      .prepare('EXPLAIN QUERY PLAN ' + sql)
      .all(...params)
      .map((row) => (row as { detail: string }).detail)
      .join('\n');

  test('queries of the audit log, card events and runs use an index', () => {
    expect(plan('SELECT * FROM audit_log WHERE actor = ? AND action = ?', 'a', 'b')).toContain(
      'audit_log_actor_action',
    );
    expect(plan('SELECT * FROM card_events WHERE created_at < ?', 'x')).toContain(
      'card_events_created',
    );
    // runs of a card in order: the unique (card_id, attempt) index already covers it.
    expect(plan('SELECT * FROM runs WHERE card_id = ? ORDER BY attempt', 'c')).toContain(
      'runs_card_attempt',
    );
    expect(plan('SELECT * FROM cards WHERE project_id = ? ORDER BY number', 'p')).toContain(
      'cards_project_number',
    );
  });
});
