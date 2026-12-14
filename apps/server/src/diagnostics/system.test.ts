import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTestApp } from '../testing/app.ts';
import { DATABASE_FILE, MANIFEST_FILE } from '../backup/files.ts';
import { bounded, readSystem } from './system.ts';

const exec = vi.hoisted(() => ({ missing: false }));
vi.mock('node:child_process', { spy: true });
import { execFile } from 'node:child_process';

let dataDir: string;
let backupDir: string;
let app: FastifyInstance;
const now = new Date('2026-01-02T12:00:00.000Z');

beforeEach(async () => {
  exec.missing = false;
  vi.mocked(execFile).mockImplementation((...args) => {
    if (args[0] !== 'git') throw new Error('Unexpected diagnostic process');
    const callback = args[3] as (err: NodeJS.ErrnoException | null, stdout: string) => void;
    callback(
      exec.missing ? Object.assign(new Error('synthetic-git-error'), { code: 'ENOENT' }) : null,
      exec.missing ? '' : 'git version 2.45.0\n',
    );
    return {} as ReturnType<typeof execFile>;
  });
  dataDir = await mkdtemp(join(tmpdir(), 'diagnostics-local-'));
  backupDir = join(dataDir, 'backups');
  app = await createTestApp({ WERKBANK_DATA: dataDir });
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function backup(name: string, createdAt: string | null) {
  const dir = join(backupDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, DATABASE_FILE), 'synthetic fixture');
  await writeFile(
    join(dir, MANIFEST_FILE),
    JSON.stringify({
      format: 1,
      created_at: createdAt,
      kind: 'auto',
      includes_master_key: false,
      folders: [],
    }),
  );
  return dir;
}

test('reads independent probes when the backup directory and Git are missing', async () => {
  exec.missing = true;
  const snapshot = await readSystem(app.ctx, now);
  expect(snapshot).toMatchObject({
    db: 'ok',
    git: 'error',
    gitVersion: null,
    freeBytes: expect.any(Number),
    lastBackupAt: null,
    backupEnabled: true,
    backupState: 'unknown',
  });
  expect(JSON.stringify(snapshot)).not.toContain(dataDir);
  expect(JSON.stringify(snapshot)).not.toContain('synthetic-git-error');
});

test('ignores partially published backups, reports malformed ones and reads the newest valid time', async () => {
  const bad = vi.fn();
  await backup('auto-20260102-090000Z', null);
  const partial = await backup('auto-20260102-110000Z.partial', '2026-01-02T11:00:00.000Z');
  await backup('auto-20251231-220000Z', '2025-12-31T22:00:00.000Z');
  expect(await readSystem(app.ctx, now, bad)).toMatchObject({
    lastBackupAt: '2025-12-31T22:00:00.000Z',
    backupState: 'stale',
  });
  expect(bad).toHaveBeenCalledOnce();
  const [, next] = await Promise.all([
    rename(partial, partial.replace(/\.partial$/, '')),
    readSystem(app.ctx, now),
  ]);
  expect(['2025-12-31T22:00:00.000Z', '2026-01-02T11:00:00.000Z']).toContain(next.lastBackupAt);
  expect(await readSystem(app.ctx, now)).toMatchObject({
    lastBackupAt: '2026-01-02T11:00:00.000Z',
    backupState: 'ok',
  });
});

test('isolates an unreadable backup location', async () => {
  await writeFile(backupDir, 'synthetic');
  expect(await readSystem(app.ctx, now)).toMatchObject({
    db: 'ok',
    git: 'ok',
    backupState: 'error',
    lastBackupAt: null,
  });
});

test('bounds an unresponsive measurement before the route deadline', async () => {
  vi.useFakeTimers();
  const aborted = vi.fn();
  const measurement = bounded((signal) => {
    signal.addEventListener('abort', aborted, { once: true });
    return new Promise<null>(() => {});
  }, null);
  await vi.advanceTimersByTimeAsync(5_500);
  await expect(measurement).resolves.toBeNull();
  expect(aborted).toHaveBeenCalledOnce();
});
