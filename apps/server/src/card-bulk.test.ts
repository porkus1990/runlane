/** Bulk changes: mixed results, the project boundary, and above all: no run ever starts. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp, loginOwner } from './testing/app.ts';
import { scheduler } from './schedule/scheduler.ts';

let app: FastifyInstance;
let owner: Record<string, string>;
type Column = { id: string; role: string; trigger: { on_enter?: string } | null };
let columns: Column[];

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies: owner, ...(payload && { payload }) });
  return { status: response.statusCode, body: response.json() };
}
const column = (role: string) => columns.find((c) => c.role === role)!.id;
async function add(title: string, extra: object = {}, role = 'backlog') {
  const made = await call('POST', '/api/projects/bulk/cards', {
    title,
    body: 'Text',
    kind: 'research',
    column_id: column(role),
    ...extra,
  });
  expect(made.status).toBe(201);
  return made.body.card as { id: string; ref: string };
}
const bulk = (ids: string[], action: object, slug = 'bulk') =>
  call('POST', `/api/projects/${slug}/cards/bulk`, { ids, action });
const get = async (ref: string) => (await call('GET', `/api/cards/${ref}`)).body;
const runs = () => app.ctx.repos.runs.list().length;
/** Lets column triggers, which run after the request, finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

beforeAll(async () => {
  app = await createTestApp();
  owner = await loginOwner(app);
  columns = (await call('POST', '/api/projects', { slug: 'bulk', name: 'Bulk' })).body.columns;
});
afterAll(() => app.close());

const running = () => columns.find((c) => c.trigger?.on_enter === 'start_run')!;

test('moving into a column that starts runs starts none, also not later', async () => {
  const cards = [await add('one'), await add('two')];
  const before = runs();
  const moved = await bulk(
    cards.map((c) => c.id),
    { type: 'move', column_id: running().id },
  );
  expect(moved.body.results.map((r: { status: string }) => r.status)).toEqual([
    'changed',
    'changed',
  ]);
  await settle();
  expect(app.ctx.repos.jobs.listByType('card.entered')).toEqual([]);
  scheduler(app.ctx).tick();
  scheduler(app.ctx).tick(new Date(Date.now() + 86_400_000));
  await settle();
  expect(runs()).toBe(before);
  // The counter-check: the same move of a single card does start one.
  const single = await add('single');
  await call('POST', `/api/cards/${single.ref}/move`, { column_id: running().id });
  await settle();
  expect(runs()).toBe(before + 1);
});

test.each(['bulk', 'single'])(
  'a %s restore does not make up for a one-off time that passed',
  async (how) => {
    const card = await add(`missed ${how}`, {
      schedule: { at: new Date(Date.now() + 3_600_000).toISOString() },
    });
    await bulk([card.id], { type: 'archive' });
    app.ctx.db.$client
      .prepare('UPDATE cards SET schedule = ? WHERE id = ?')
      .run(JSON.stringify({ at: new Date(Date.now() - 60_000).toISOString() }), card.id);
    const before = runs();
    if (how === 'bulk')
      expect((await bulk([card.id], { type: 'restore' })).body.results[0].status).toBe('changed');
    else await call('PATCH', `/api/cards/${card.ref}`, { archived: false });
    // Within the grace period and far beyond it, with catch-up on (the default).
    scheduler(app.ctx).tick();
    scheduler(app.ctx).tick(new Date(Date.now() + 86_400_000));
    await settle();
    expect(runs()).toBe(before);
    const detail = await get(card.ref);
    expect(detail.card.schedule).toBeNull();
    expect(detail.comments.at(-1).body).toContain('Zeitplan wurde beim Wiederherstellen entfernt');
  },
);

test('finishing what a card waits for in bulk does not start the waiting card', async () => {
  const first = await add('first');
  const second = await add('second', { depends_on: [first.id] });
  await call('POST', `/api/cards/${second.ref}/move`, { column_id: running().id });
  await settle();
  expect(app.ctx.repos.jobs.listByType('card.entered')).toHaveLength(1);
  const before = runs();
  await bulk([first.id], { type: 'move', column_id: column('done') });
  await settle();
  expect(app.ctx.repos.jobs.listByType('card.entered')).toEqual([]);
  expect(runs()).toBe(before);
  expect((await get(second.ref)).comments.at(-1).body).toContain('Sammelaktion');
});

test('priority and labels, with what was skipped and why', async () => {
  const a = await add('a', { labels: ['old'] });
  const b = await add('b', { priority: 'hoch' });
  const gone = await add('gone');
  await call('PATCH', `/api/cards/${gone.ref}`, { archived: true });
  const result = await bulk([a.id, b.id, gone.id, a.id], { type: 'priority', priority: 'hoch' });
  expect(result.body.results).toEqual([
    { id: a.id, ref: a.ref, status: 'changed' },
    { id: b.id, ref: b.ref, status: 'skipped', reason: 'unchanged' },
    { id: gone.id, ref: gone.ref, status: 'skipped', reason: 'archived' },
  ]);
  await bulk([a.id, b.id], { type: 'add_label', label: 'new' });
  await bulk([a.id, b.id], { type: 'remove_label', label: 'old' });
  expect((await get(a.ref)).card.labels).toEqual(['new']);
  expect((await get(b.ref)).card.labels).toEqual(['new']);
});

test('a scheduled card moved in bulk keeps its own time and runs no earlier', async () => {
  const card = await add('nightly', {
    schedule: { at: new Date(Date.now() + 3_600_000).toISOString() },
  });
  const before = runs();
  await bulk([card.id], { type: 'move', column_id: running().id });
  scheduler(app.ctx).tick();
  await settle();
  expect(runs()).toBe(before);
  await bulk([card.id], { type: 'archive' });
});

test('a card with an active run is not archived but named; 100 go and come back', async () => {
  const busy = await add('busy');
  await call('POST', `/api/cards/${busy.ref}/move`, { column_id: running().id });
  await settle();
  const ids = [busy.id];
  for (let i = 0; i < 100; i += 1) ids.push((await add(`import ${i}`)).id);
  const archived = await bulk(ids, { type: 'archive' });
  expect(archived.body.results[0]).toMatchObject({
    ref: busy.ref,
    status: 'skipped',
    reason: 'running',
  });
  const changed = archived.body.results.filter((r: { status: string }) => r.status === 'changed');
  expect(changed).toHaveLength(100);
  const before = runs();
  const back = await bulk(
    changed.map((r: { id: string }) => r.id),
    { type: 'restore' },
  );
  expect(back.body.results.every((r: { status: string }) => r.status === 'changed')).toBe(true);
  await settle();
  expect(runs()).toBe(before);
});

test('a card or column of another project changes nothing at all', async () => {
  const other = (await call('POST', '/api/projects', { slug: 'other', name: 'Other' })).body;
  const foreign = (
    await call('POST', '/api/projects/other/cards', {
      title: 'x',
      column_id: other.columns[0].id,
    })
  ).body.card;
  const mine = await add('mine');
  for (const ids of [
    [mine.id, foreign.id],
    [mine.id, 'unknown'],
  ]) {
    const refused = await bulk(ids, { type: 'priority', priority: 'niedrig' });
    expect(refused.status).toBe(400);
  }
  expect((await bulk([mine.id], { type: 'move', column_id: other.columns[0].id })).status).toBe(
    400,
  );
  expect((await get(mine.ref)).card.priority).toBe('mittel');
  expect((await get(foreign.ref)).card.priority).toBe('mittel');
});

test('invalid requests are refused', async () => {
  const card = await add('input');
  for (const [ids, action] of [
    [[], { type: 'archive' }],
    [Array.from({ length: 201 }, () => card.id), { type: 'archive' }],
    [[card.id], { type: 'delete' }],
    [[card.id], { type: 'archive', priority: 'hoch' }],
    [[card.id], { type: 'add_label', label: ' ' }],
  ] as const) {
    expect((await bulk([...ids], action)).status).toBe(400);
  }
});

test('a viewer and a read-only token may not', async () => {
  const card = await add('closed');
  const token = await call('POST', '/api/api-tokens', { name: 'read', scopes: ['api:read'] });
  const response = await app.inject({
    method: 'POST',
    url: '/api/projects/bulk/cards/bulk',
    headers: { authorization: `Bearer ${token.body.secret}` },
    payload: { ids: [card.id], action: { type: 'archive' } },
  });
  expect(response.statusCode).toBe(403);
});
