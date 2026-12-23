import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseTooNewError, migrationStatus, openDatabase } from '@runlane/db';
import { buildApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { readDiagnostics } from '../diagnostics/report.ts';
import { backupCommand } from './cli.ts';
import { createBackup } from './create.ts';
import { readManifest } from './files.ts';
import { runPostCommand } from './post-command.ts';
import { restoreBackup } from './restore.ts';
import { backupHealth } from './state.ts';

let root: string;
let dataDir: string;
let backupDir: string;
const dbFile = () => join(dataDir, 'runlane.db');

/** Marks the migrations of a database as written by a newer version. */
function makeNewer(file: string): number {
  const db = openDatabase(file);
  const { expected } = migrationStatus(db.$client);
  db.$client
    .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
    .run('from-the-future', expected + 1000);
  db.$client.close();
  return expected + 1000;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'runlane-hd3-'));
  dataDir = join(root, 'data');
  backupDir = join(dataDir, 'backups');
  mkdirSync(dataDir);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('downgrade guard', () => {
  it('refuses a database that a newer version wrote, and leaves it untouched', () => {
    openDatabase(dbFile()).$client.close();
    const newer = makeNewer(dbFile());
    expect(() => openDatabase(dbFile())).toThrow(DatabaseTooNewError);
    expect(() => openDatabase(dbFile())).toThrow(/docs\/upgrade\.md/);
    const db = openDatabase(dbFile(), { allowNewer: true });
    expect(migrationStatus(db.$client).applied).toBe(newer);
    db.$client.close();
  });

  it('opens a current database and creates a new one', () => {
    openDatabase(dbFile()).$client.close();
    openDatabase(dbFile()).$client.close();
  });

  it('makes the server exit with an error and a hint', () => {
    openDatabase(dbFile()).$client.close();
    makeNewer(dbFile());
    const result = spawnSync(process.execPath, ['apps/server/src/main.ts', 'serve'], {
      cwd: join(import.meta.dirname, '../../../..'),
      env: { PATH: process.env.PATH, RUNLANE_DATA: dataDir, RUNLANE_PORT: '0' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('neueren Version');
    expect(result.stderr).toContain('docs/upgrade.md');
  });
});

describe('schema version in the backup', () => {
  it('records it and refuses a newer backup unless forced', async () => {
    openDatabase(dbFile()).$client.close();
    const current = await createBackup({ dataDir, backupDir, kind: 'manual' });
    const { expected } = migrationStatus(openDatabase(':memory:').$client);
    expect(readManifest(current.path).schema_version).toBe(expected);

    makeNewer(dbFile());
    const newer = await createBackup({ dataDir, backupDir, kind: 'manual' });
    expect(readManifest(newer.path).schema_version).toBe(expected + 1000);

    const target = join(root, 'other');
    expect(() => restoreBackup({ source: newer.path, dataDir: target, envKey: null })).toThrow(
      /neueren Version/,
    );
    expect(() => readFileSync(join(target, 'runlane.db'))).toThrow();

    const forced = restoreBackup({
      source: newer.path,
      dataDir: target,
      envKey: null,
      forceNewer: true,
    });
    expect(forced.keyStatus).toBe('no_secrets');
    // A current backup restores as before.
    restoreBackup({ source: current.path, dataDir: join(root, 'third'), envKey: null });
  });

  it('accepts older backups without the field and knows the CLI flag', async () => {
    openDatabase(dbFile()).$client.close();
    const backup = await createBackup({ dataDir, backupDir, kind: 'manual' });
    const manifest = JSON.parse(readFileSync(join(backup.path, 'manifest.json'), 'utf8'));
    delete manifest.schema_version;
    writeFileSync(join(backup.path, 'manifest.json'), JSON.stringify(manifest));
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const env = { RUNLANE_DATA: join(root, 'cli') };
    expect(await backupCommand('restore', ['--force-newer', backup.path], env)).toBe(0);
  });
});

describe('post backup command', () => {
  const script = (body: string) => {
    const file = join(root, 'hook.mjs');
    writeFileSync(file, body);
    return [process.execPath, file];
  };

  it('passes the path as the last argument', async () => {
    const marker = join(root, 'marker');
    const command = script(
      `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, process.argv[2]);`,
    );
    const result = await runPostCommand({ command, path: '/some/backup', timeoutSeconds: 20 });
    expect(result.outcome).toBe('ok');
    expect(readFileSync(marker, 'utf8')).toBe('/some/backup');
  });

  it('does not run a shell', async () => {
    const marker = join(root, 'injected');
    const result = await runPostCommand({
      command: [process.execPath, '-e', '0', ';', 'touch', marker, '#'],
      path: `x; touch ${marker}`,
      timeoutSeconds: 20,
    });
    expect(result.outcome).toBe('ok');
    expect(() => readFileSync(marker)).toThrow();
  });

  it('reports failure and timeout', async () => {
    const fail = script('process.exit(3);');
    expect((await runPostCommand({ command: fail, path: 'x', timeoutSeconds: 20 })).outcome).toBe(
      'failed',
    );
    const missing = await runPostCommand({
      command: ['/no/such/program'],
      path: 'x',
      timeoutSeconds: 5,
    });
    expect(missing).toEqual({ outcome: 'failed', program: 'program' });
    const hang = script('setTimeout(() => {}, 60000);');
    expect((await runPostCommand({ command: hang, path: 'x', timeoutSeconds: 1 })).outcome).toBe(
      'timeout',
    );
  });
});

describe('alarm on a failed backup', () => {
  const start = async (extra: Record<string, string>) => {
    const config = loadConfig({
      RUNLANE_DATA: dataDir,
      RUNLANE_LOG_LEVEL: 'silent',
      RUNLANE_WEB_DIST: 'does-not-exist',
      RUNLANE_METRICS_TOKEN: 'm'.repeat(32),
      ...extra,
    });
    const db = openDatabase(dbFile());
    const app = await buildApp({ config, db });
    await app.ready();
    return { app, db };
  };
  const metrics = async (app: Awaited<ReturnType<typeof start>>['app']) =>
    (
      await app.inject({
        url: '/metrics',
        headers: { authorization: `Bearer ${'m'.repeat(32)}` },
      })
    ).body;

  it('shows a failing hook as metric and warning', async () => {
    const { app, db } = await start({ RUNLANE_BACKUP_POST_COMMAND: '/no/such/program' });
    await vi.waitFor(() => expect(backupHealth(app.ctx).hookFailed).toBe(true));
    expect(await metrics(app)).toContain('runlane_backup_hook_failed 1');
    expect((await readDiagnostics(app.ctx)).notices).toContain('backup_failed');
    expect(app.ctx.repos.auditLog.page('', 50).some((e) => e.action === 'backup.hook_failed')).toBe(
      true,
    );
    await app.close();
    db.$client.close();
  });

  it('shows a failing backup, a working hook shows nothing', async () => {
    const file = join(root, 'not-a-folder');
    writeFileSync(file, '');
    const broken = await start({ RUNLANE_BACKUP_DIR: file });
    await vi.waitFor(() => expect(backupHealth(broken.app.ctx).failed).toBe(true));
    expect(await metrics(broken.app)).toContain('runlane_backup_failed 1');
    await broken.app.close();
    broken.db.$client.close();

    const marker = join(root, 'copied');
    const hook = join(root, 'ok.mjs');
    writeFileSync(
      hook,
      `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'x');`,
    );
    const good = await start({ RUNLANE_BACKUP_POST_COMMAND: `${process.execPath} ${hook}` });
    await vi.waitFor(() => expect(readFileSync(marker, 'utf8')).toBe('x'));
    expect(backupHealth(good.app.ctx)).toEqual({ failed: false, hookFailed: false });
    expect((await readDiagnostics(good.app.ctx)).notices).not.toContain('backup_failed');
    await good.app.close();
    good.db.$client.close();
  });
});
