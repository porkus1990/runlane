/** Due dates in the lists the board and the overview read. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { unpackWork, type WorkRow } from '@runlane/shared/workspace';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let owner: Record<string, string>;
let columns: { id: string; role: string }[];

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();

async function call(method: 'GET' | 'POST', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies: owner, ...(payload && { payload }) });
  return response.json();
}

beforeAll(async () => {
  app = await createTestApp();
  owner = await loginOwner(app);
  columns = (await call('POST', '/api/projects', { slug: 'due', name: 'Due' })).columns;
  const column = (role: string) => columns.find((c) => c.role === role)!.id;
  for (const [title, due_at, role] of [
    ['late', day(-3), 'backlog'],
    ['soon', day(1), 'backlog'],
    ['far', day(30), 'backlog'],
    ['finished', day(-3), 'done'],
    ['plain', null, 'backlog'],
  ] as const) {
    await call('POST', '/api/projects/due/cards', { title, due_at, column_id: column(role) });
  }
});
afterAll(() => app.close());

test('the overview lists unfinished due cards apart from "needs you"', async () => {
  const overview = await call('GET', '/api/workspace?view=overview');
  const due = (overview.due as WorkRow[]).map(unpackWork);
  // Everything that can be overdue somewhere in the world; the browser decides the day.
  expect(due.map((c) => c.title).sort()).toEqual(['late', 'soon']);
  expect(due.every((c) => c.due_at)).toBe(true);
  expect(overview.rows).toEqual([]);
  expect((await call('GET', '/api/workspace?view=counts')).count).toBe(0);
});

test('the compact board and the work list carry the date', async () => {
  const board = await call('GET', '/api/projects/due/board?view=compact');
  const titles = board.cards
    .filter((c: { due_at: string | null }) => c.due_at)
    .map((c: { title: string }) => c.title);
  expect(titles.sort()).toEqual(['far', 'finished', 'late', 'soon']);
  const work = await call('GET', '/api/workspace');
  expect(work.cards.filter((c: { due_at: string | null }) => c.due_at)).toHaveLength(4);
});
