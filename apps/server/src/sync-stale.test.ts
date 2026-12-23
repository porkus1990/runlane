/** A sync that silently stopped must show up for the owner (P0-9). Invented data, no real service. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { syncMappingSchema } from '@runlane/shared';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
});
afterEach(() => app.close());

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function source(schedule: string | null, lastSuccess: number, extra = {}) {
  return app.ctx.repos.syncSources.create({
    connector: 'fake',
    name: 'Ticketliste',
    schedule,
    last_run_at: ago(lastSuccess),
    ...extra,
  });
}

const stale = async () => {
  const response = await app.inject({ url: '/api/diagnostics/sync', cookies });
  expect(response.statusCode, response.body).toBe(200);
  return response.json().stale as {
    source_id: string;
    name: string;
    last_success_at: string | null;
    reason: string;
  }[];
};

test('reports only after two missed runs and at least one hour', async () => {
  // Every five minutes: two intervals have passed, the hour has not.
  const fresh = source('*/5 * * * *', HOUR / 2);
  expect(await stale()).toEqual([]);
  app.ctx.repos.syncSources.update(fresh.id, { last_run_at: ago(2 * HOUR) });
  // The last run succeeded then and nothing ran since.
  expect(await stale()).toMatchObject([{ source_id: fresh.id, reason: 'not_run' }]);
  // Daily: two hours are far from two intervals.
  app.ctx.repos.syncSources.update(fresh.id, { schedule: '0 3 * * *' });
  expect(await stale()).toEqual([]);
});

test('names the error and the last success; a success clears the entry', async () => {
  const row = source('*/15 * * * *', 0, { status: 'error', last_error_code: 'unauthorized' });
  const done = ago(5 * HOUR);
  const run = app.ctx.repos.syncRuns.start({ source_id: row.id, kind: 'discover' }, done);
  app.ctx.repos.syncRuns.finish(run.id, { status: 'succeeded', counts: {} }, done);
  expect(await stale()).toEqual([
    { source_id: row.id, name: 'Ticketliste', last_success_at: done, reason: 'unauthorized' },
  ]);
  app.ctx.repos.syncSources.update(row.id, {
    status: 'active',
    last_error_code: null,
    last_run_at: ago(0),
  });
  expect(await stale()).toEqual([]);
});

test('a broken link counts even when the board discovery still works', async () => {
  const row = source('*/15 * * * *', 60_000);
  const project = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies,
    payload: { slug: 'ablage', name: 'Ablage' },
  });
  const board = app.ctx.repos.syncBoards.create({
    source_id: row.id,
    external_board_id: 'b1',
    name: 'Board',
    last_seen_at: ago(0),
    state: 'linked',
  });
  app.ctx.repos.syncLinks.create({
    source_id: row.id,
    board_id: board.id,
    project_id: project.json().project.id,
    mapping: syncMappingSchema.parse({}),
    last_run_at: ago(60_000),
    last_error_code: 'transient',
    created_at: ago(3 * HOUR),
  });
  expect(await stale()).toMatchObject([
    { source_id: row.id, last_success_at: null, reason: 'transient' },
  ]);
});

test('paused and manual sources are never reported', async () => {
  source('*/5 * * * *', 9 * HOUR, { status: 'paused' });
  source(null, 9 * HOUR);
  expect(await stale()).toEqual([]);
});

test('owner only', async () => {
  const response = await app.inject({ url: '/api/diagnostics/sync' });
  expect(response.statusCode).toBe(401);
});
