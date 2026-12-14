import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { readDiagnostics } from './report.ts';
import { diagnosticsExportSchema, diagnosticsSchema } from './schema.ts';

let app: FastifyInstance;
let dataDir: string;
const marker = 'synthetic-private-diagnostics-marker';

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'diagnostics-report-'));
  app = await createTestApp({ WERKBANK_DATA: dataDir });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

test('counts only final statuses in the open/closed finished_at interval', async () => {
  await app.ready();
  const project = app.ctx.repos.projects.create({ name: marker, slug: 'fixture', sort: 'a' });
  const column = app.ctx.repos.columns.create({
    project_id: project.id,
    name: marker,
    role: 'todo',
    sort: 'a',
  });
  const card = app.ctx.repos.cards.create({
    project_id: project.id,
    column_id: column.id,
    title: marker,
    sort: 'a',
  });
  const now = new Date('2026-01-02T12:00:00.000Z');
  const times = [
    ['succeeded', '2026-01-01T12:00:00.000Z'],
    ['succeeded', '2026-01-01T12:00:00.001Z'],
    ['failed', '2026-01-02T12:00:00.000Z'],
    ['timed_out', '2026-01-02T10:00:00.000Z'],
    ['cancelled', '2026-01-02T10:00:00.000Z'],
    ['cancelled', '2026-01-02T12:00:00.001Z'],
    ['running', '2026-01-02T10:00:00.000Z'],
    ['failed', null],
  ] as const;
  times.forEach(([status, finished_at], index) => {
    app.ctx.repos.runs.create({
      card_id: card.id,
      attempt: index + 1,
      executor: 'codex-cli',
      prompt: marker,
      status,
      finished_at,
    });
  });
  const snapshot = await readDiagnostics(app.ctx, now);
  expect(snapshot.runs24h).toEqual({ succeeded: 1, failed: 1, timed_out: 1, cancelled: 1 });
  expect(JSON.stringify(snapshot)).not.toContain(marker);
});

test('serves report and flat export with no-store and one shared rate limit', async () => {
  const cookies = await loginOwner(app);
  app.ctx.repos.runners.create({
    kind: 'remote',
    name: marker,
    status: 'offline',
    capabilities: { executors: ['codex-cli'], os: marker, tools: [], labels: [marker] },
    limits: { max_parallel: 1, resources: {} },
  });
  for (let n = 0; n < 20; n++) {
    const url = n % 2 ? '/api/diagnostics/export' : '/api/diagnostics';
    const result = await app.inject({ url, cookies });
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).not.toContain(marker);
    expect(result.body).not.toContain(dataDir);
    expect(
      (n % 2 ? diagnosticsExportSchema : diagnosticsSchema).safeParse(result.json()).success,
    ).toBe(true);
  }
  expect((await app.inject({ url: '/api/diagnostics', cookies })).statusCode).toBe(429);
  expect((await app.inject({ url: '/api/health' })).statusCode).toBe(404);
  expect((await app.inject({ url: '/health' })).json()).toEqual({ status: 'ok' });
});

test('returns a partial result with neutral codes when independent probes fail', async () => {
  const cookies = await loginOwner(app);
  vi.spyOn(app.ctx.repos.runners, 'list').mockImplementation(() => {
    throw new Error(marker);
  });
  const prepare = app.ctx.db.$client.prepare.bind(app.ctx.db.$client);
  vi.spyOn(app.ctx.db.$client, 'prepare').mockImplementation((sql) => {
    if (sql.includes('FROM runs') || sql === 'SELECT 1') throw new Error(marker);
    return prepare(sql);
  });
  const reply = await app.inject({ url: '/api/diagnostics', cookies });
  expect(reply.statusCode).toBe(200);
  expect(reply.json()).toMatchObject({
    system: { db: 'error', freeBytes: expect.any(Number) },
    runs24h: null,
    notices: expect.arrayContaining(['db_error', 'partial']),
  });
  expect(reply.body).not.toContain(marker);
});
