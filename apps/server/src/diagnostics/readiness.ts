/** Readiness probe: can this instance take traffic? Details are for the owner and monitoring only. */
import { statfs } from 'node:fs/promises';
import { migrationStatus } from '@runlane/db';
import { listBackups } from '../backup/files.ts';
import type { AppContext } from '../context.ts';
import { REVISION, VERSION } from '../version.ts';

/** Same limit as the diagnostics page: an automatic backup is daily, so 36 hours is overdue. */
const BACKUP_STALE_MS = 36 * 60 * 60_000;
const MIB = 1024 * 1024;

export type CheckState = 'ok' | 'fail' | 'warn' | 'disabled';

export interface ReadinessReport {
  status: 'ok' | 'unavailable';
  version: string;
  revision: string | null;
  checks: {
    database: { status: CheckState };
    disk: {
      status: CheckState;
      freeBytes: number | null;
      totalBytes: number | null;
      freePercent: number | null;
    };
    migrations: { status: CheckState; expected: number | null; applied: number | null };
    backup: { status: CheckState; lastBackupAt: string | null };
  };
}

export interface ReadinessDeps {
  /** Free and total bytes of the filesystem holding `path`; replaceable in tests. */
  disk?: (path: string) => Promise<{ free: number; total: number }>;
  now?: Date;
}

async function realDisk(path: string): Promise<{ free: number; total: number }> {
  const s = await statfs(path, { bigint: true });
  return { free: Number(s.bavail * s.bsize), total: Number(s.blocks * s.bsize) };
}

/** Takes the write lock and gives it back: proves the file is writable without leaving data. */
function databaseWritable(ctx: AppContext): boolean {
  const client = ctx.db.$client;
  const previous = client.pragma('busy_timeout', { simple: true }) as number;
  try {
    // A long-held lock must not stall the event loop for the full default timeout.
    client.pragma('busy_timeout = 1000');
    client.exec('BEGIN IMMEDIATE');
    client.exec('ROLLBACK');
    return true;
  } catch {
    if (client.inTransaction) client.exec('ROLLBACK');
    return false;
  } finally {
    client.pragma(`busy_timeout = ${previous}`);
  }
}

export async function runReadiness(
  ctx: AppContext,
  { disk = realDisk, now = new Date() }: ReadinessDeps = {},
): Promise<ReadinessReport> {
  const { config } = ctx;
  const database: CheckState = databaseWritable(ctx) ? 'ok' : 'fail';

  let diskCheck: ReadinessReport['checks']['disk'] = {
    status: 'fail',
    freeBytes: null,
    totalBytes: null,
    freePercent: null,
  };
  try {
    const { free, total } = await disk(config.dataDir);
    const freePercent = total > 0 ? (free / total) * 100 : 0;
    const enough = free >= config.readyMinFreeMb * MIB && freePercent >= config.readyMinFreePercent;
    diskCheck = {
      status: enough ? 'ok' : 'fail',
      freeBytes: free,
      totalBytes: total,
      freePercent: Math.round(freePercent * 10) / 10,
    };
  } catch {
    // Unreadable disk figures count as not ready.
  }

  let migrations: ReadinessReport['checks']['migrations'] = {
    status: 'fail',
    expected: null,
    applied: null,
  };
  try {
    const { expected, applied } = migrationStatus(ctx.db.$client);
    migrations = { status: expected === applied ? 'ok' : 'fail', expected, applied };
  } catch {
    // Missing bookkeeping table or journal: not ready.
  }

  let backup: ReadinessReport['checks']['backup'] = { status: 'disabled', lastBackupAt: null };
  if (config.backupEnabled) {
    try {
      const newest = listBackups(config.backupDir).find((b) => b.manifest.kind === 'auto');
      const at = newest?.manifest.created_at ?? null;
      const stale = at === null || now.getTime() - Date.parse(at) > BACKUP_STALE_MS;
      // Warning only: an old backup must not take the instance out of rotation.
      backup = { status: stale ? 'warn' : 'ok', lastBackupAt: at };
    } catch {
      backup = { status: 'warn', lastBackupAt: null };
    }
  }

  const ready = database === 'ok' && diskCheck.status === 'ok' && migrations.status === 'ok';
  return {
    status: ready ? 'ok' : 'unavailable',
    version: VERSION,
    revision: REVISION,
    checks: { database: { status: database }, disk: diskCheck, migrations, backup },
  };
}
