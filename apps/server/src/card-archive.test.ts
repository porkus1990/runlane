/** The archive of a project: read page by page, and restoring starts nothing. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let owner: Record<string, string>;
let columns: { id: string; trigger: { on_enter?: string } | null }[];

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const response = await app.inject({
    method,
    url,
    cookies: owner,
    ...(payload && { payload }),
  });
  return { status: response.statusCode, body: response.json() };
}

const add = async (title: string, column_id: string) =>
  (await call('POST', '/api/projects/arch/cards', { title, column_id })).body.card.ref as string;

beforeAll(async () => {
  app = await createTestApp();
  owner = await loginOwner(app);
  columns = (await call('POST', '/api/projects', { slug: 'arch', name: 'Arch' })).body.columns;
});
afterAll(() => app.close());

test('the archive is paged, latest change first, and the board order stays without paging', async () => {
  const refs: string[] = [];
  for (let i = 0; i < 5; i += 1) refs.push(await add(`Old ${i}`, columns[0]!.id));
  await add('Active', columns[0]!.id);
  for (const ref of refs) await call('PATCH', `/api/cards/${ref}`, { archived: true });

  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const page: { body: { cards: { ref: string }[]; next_cursor: string | null } } = await call(
      'GET',
      '/api/projects/arch/cards?archived=true&limit=2' +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    );
    expect(page.body.cards.length).toBeLessThanOrEqual(2);
    seen.push(...page.body.cards.map((c) => c.ref));
    cursor = page.body.next_cursor;
  } while (cursor);
  expect(seen).toEqual([...refs].reverse());

  const whole = await call('GET', '/api/projects/arch/cards?archived=true');
  expect(whole.body.cards.map((c: { ref: string }) => c.ref)).toEqual(refs);
  expect(whole.body).not.toHaveProperty('next_cursor');
  expect((await call('GET', '/api/projects/arch/cards?limit=0')).status).toBe(400);
  expect((await call('GET', '/api/projects/arch/cards?cursor=nonsense')).status).toBe(400);
});

test('restoring a card into a column that starts runs does not start one', async () => {
  const starting = columns.find((c) => c.trigger?.on_enter === 'start_run')!;
  expect(starting).toBeDefined();
  const backlog = await add('Sleeper', columns[0]!.id);
  await call('PATCH', `/api/cards/${backlog}`, { archived: true });
  // Put it where entering would start a run, without entering.
  app.ctx.db.$client
    .prepare('UPDATE cards SET column_id = ? WHERE title = ?')
    .run(starting.id, 'Sleeper');
  const restored = await call('PATCH', `/api/cards/${backlog}`, { archived: false });
  expect(restored.status).toBe(200);
  expect(restored.body.card.column_id).toBe(starting.id);
  expect((await call('GET', `/api/cards/${backlog}/runs`)).body.runs).toEqual([]);
});
