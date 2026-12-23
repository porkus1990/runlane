import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { runReadiness } from './diagnostics/readiness.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

const TOKEN = 'm'.repeat(40);
const GIB = 1024 ** 3;
const plenty = async () => ({ free: 50 * GIB, total: 100 * GIB });
let app: FastifyInstance;
let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ready-'));
  app = await createTestApp({
    RUNLANE_METRICS_TOKEN: TOKEN,
    RUNLANE_DATA: dir,
    RUNLANE_BACKUP_DIR: join(dir, 'backups'),
  });
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

test('/health stays plain liveness', async () => {
  const response = await app.inject('/health');
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'ok' });
});

test('anonymous /ready returns only the status', async () => {
  const response = await app.inject('/ready');
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'ok' });
});

test('anonymous 503 also has no details', async () => {
  const failing = await createTestApp({ RUNLANE_READY_MIN_FREE_MB: '10000000' });
  const response = await failing.inject('/ready');
  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({ status: 'unavailable' });
  await failing.close();
});

test('a wrong token or a bearer header does not reveal details', async () => {
  const wrong = await app.inject({ url: '/ready', headers: { authorization: 'Bearer nope' } });
  expect(wrong.json()).toEqual({ status: 'ok' });
});

test('the metrics token gets the detail view', async () => {
  const response = await app.inject({
    url: '/ready',
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  expect(response.statusCode).toBe(200);
  const body = response.json();
  expect(body.status).toBe('ok');
  expect(body.version).toEqual(expect.any(String));
  expect(body.checks.database.status).toBe('ok');
  expect(body.checks.migrations.status).toBe('ok');
  expect(body.checks.disk.freeBytes).toEqual(expect.any(Number));
});

test('an owner session gets the detail view', async () => {
  const cookies = await loginOwner(app);
  const body = (await app.inject({ url: '/ready', cookies })).json();
  expect(body.checks.database.status).toBe('ok');
});

test('write failure makes the instance unavailable and rolls back', async () => {
  const client = app.ctx.db.$client;
  const exec = client.exec.bind(client);
  vi.spyOn(client, 'exec').mockImplementation((sql: string) => {
    if (sql === 'BEGIN IMMEDIATE') throw new Error('SQLITE_READONLY');
    return exec(sql);
  });
  const response = await app.inject({
    url: '/ready',
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  expect(response.statusCode).toBe(503);
  expect(response.json().checks.database.status).toBe('fail');
  expect(client.inTransaction).toBe(false);
});

test('too little free space (absolute and relative) fails', async () => {
  const low = await runReadiness(app.ctx, {
    disk: async () => ({ free: 100 * 1024 ** 2, total: 100 * GIB }),
  });
  expect(low.status).toBe('unavailable');
  expect(low.checks.disk.status).toBe('fail');
  const percent = await runReadiness(app.ctx, {
    disk: async () => ({ free: GIB, total: 100 * GIB }),
  });
  expect(percent.checks.disk.status).toBe('fail');
  expect((await runReadiness(app.ctx, { disk: plenty })).checks.disk.status).toBe('ok');
});

test('unreadable disk figures fail', async () => {
  const report = await runReadiness(app.ctx, {
    disk: async () => {
      throw new Error('ENOENT');
    },
  });
  expect(report.status).toBe('unavailable');
});

test('a diverging migration state fails', async () => {
  app.ctx.db.$client
    .prepare(
      'DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)',
    )
    .run();
  const report = await runReadiness(app.ctx, { disk: plenty });
  expect(report.status).toBe('unavailable');
  expect(report.checks.migrations.status).toBe('fail');
  expect(report.checks.migrations.applied ?? 0).toBeLessThan(
    report.checks.migrations.expected ?? 0,
  );
});

function backupAt(createdAt: string): void {
  const folder = join(dir, 'backups', 'auto-20200101-000000Z');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'runlane.db'), '');
  writeFileSync(
    join(folder, 'manifest.json'),
    JSON.stringify({ format: 1, kind: 'auto', created_at: createdAt, version: '0', files: [] }),
  );
}

test('an old or missing backup warns but stays ready', async () => {
  const missing = await runReadiness(app.ctx, { disk: plenty });
  expect(missing.checks.backup.status).toBe('warn');
  expect(missing.status).toBe('ok');
  backupAt('2020-01-01T00:00:00.000Z');
  const old = await runReadiness(app.ctx, { disk: plenty });
  expect(old.checks.backup.status).toBe('warn');
  expect(old.status).toBe('ok');
});

test('a fresh backup is ok, disabled backups are not checked', async () => {
  backupAt(new Date().toISOString());
  expect((await runReadiness(app.ctx, { disk: plenty })).checks.backup.status).toBe('ok');
  const off = await createTestApp({ RUNLANE_BACKUP: '0' });
  expect((await runReadiness(off.ctx, { disk: plenty })).checks.backup.status).toBe('disabled');
  await off.close();
});
