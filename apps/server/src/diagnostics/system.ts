import { execFile } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { lstat, readFile, readdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { REVISION, VERSION } from '../version.ts';
import { backupDatabaseName, DATABASE_FILE, MANIFEST_FILE, readManifest } from '../backup/files.ts';
import type { AppContext } from '../context.ts';
import { systemSnapshotSchema, utcTimestamp, type SystemSnapshot } from './schema.ts';

const PROBE_MS = 5_500;
const STALE_MS = 36 * 60 * 60_000;
const backupName = /^(auto|manual)-\d{8}-\d{6}Z(-\d+)?$/;
const backupManifest = z.object({
  created_at: utcTimestamp,
  kind: z.enum(['auto', 'manual']),
  includes_master_key: z.boolean(),
  folders: z.array(z.string()),
});

export async function bounded<T>(
  probe: (signal: AbortSignal) => T | Promise<T>,
  fallback: T,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => probe(controller.signal)),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => {
          resolve(fallback);
          controller.abort();
        }, PROBE_MS);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

function database(ctx: AppContext): SystemSnapshot['db'] {
  ctx.db.$client.prepare('SELECT 1').get();
  return 'ok';
}

function gitVersion(): Promise<Pick<SystemSnapshot, 'git' | 'gitVersion'>> {
  return new Promise((resolve) => {
    // Verified with git --help. Limit process output and accept only the numeric version token.
    execFile('git', ['--version'], { timeout: 5000, maxBuffer: 4096 }, (error, stdout) => {
      const version = /^git version (\d+\.\d+\.\d+(?:\.\d+)?)(?:[. -][a-z][\w.-]*)?\s*$/i.exec(
        stdout,
      )?.[1];
      if (error || !version) {
        resolve({ git: error?.code === 'ENOENT' ? 'error' : 'unknown', gitVersion: null });
      } else {
        resolve({ git: 'ok', gitVersion: version });
      }
    });
  });
}

async function environment(
  platform: SystemSnapshot['platform'],
  signal: AbortSignal,
): Promise<SystemSnapshot['environment']> {
  if (platform === 'unknown') return 'unknown';
  if (platform !== 'linux') return 'native';
  const docker = await lstat('/.dockerenv').then(
    () => true,
    () => false,
  );
  const podman = await lstat('/run/.containerenv').then(
    () => true,
    () => false,
  );
  if (docker || podman) return 'container';
  if (process.env.WSL_INTEROP || process.env.WSL_DISTRO_NAME) return 'wsl';
  const release = await readFile('/proc/sys/kernel/osrelease', { encoding: 'utf8', signal });
  return /microsoft|wsl/i.test(release) ? 'wsl' : 'native';
}

interface BackupObservation {
  lastBackupAt: string | null;
  backupState: SystemSnapshot['backupState'];
  invalid: boolean;
}

async function backups(
  ctx: AppContext,
  now: Date,
  signal: AbortSignal,
): Promise<BackupObservation> {
  let names: Dirent[];
  try {
    names = await readdir(ctx.config.backupDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    names = [];
  }
  let newest: number | null = null;
  let invalid = false;
  for (const entry of names) {
    signal.throwIfAborted();
    const name = backupName.exec(entry.name);
    if (!name) continue;
    try {
      const path = join(ctx.config.backupDir, entry.name);
      if (!entry.isDirectory()) throw new Error();
      const [metadata, db] = await Promise.all([
        lstat(join(path, MANIFEST_FILE)),
        lstat(join(path, backupDatabaseName(path) ?? DATABASE_FILE)),
      ]);
      if (!metadata.isFile() || metadata.size > 64 * 1024 || !db.isFile()) throw new Error();
      const backup = backupManifest.parse(readManifest(path));
      const created = Date.parse(backup.created_at);
      if (backup.kind !== name[1] || !Number.isFinite(created) || created > now.getTime()) {
        throw new Error();
      }
      if (newest === null || created > newest) newest = created;
    } catch {
      invalid = true;
    }
  }
  return {
    lastBackupAt: newest === null ? null : new Date(newest).toISOString(),
    backupState: !ctx.config.backupEnabled
      ? 'disabled'
      : newest === null
        ? 'unknown'
        : now.getTime() - newest > STALE_MS
          ? 'stale'
          : 'ok',
    invalid,
  };
}

export async function readSystem(
  ctx: AppContext,
  now = new Date(),
  observeInvalidBackup: () => void = () => {},
): Promise<SystemSnapshot> {
  const validPlatform = systemSnapshotSchema.shape.platform.safeParse(process.platform);
  const platform = validPlatform.success ? validPlatform.data : 'unknown';
  const [env, db, git, freeBytes, backup] = await Promise.all([
    bounded((signal) => environment(platform, signal), 'unknown'),
    bounded<SystemSnapshot['db']>(() => database(ctx), 'error'),
    bounded(gitVersion, { git: 'unknown', gitVersion: null }),
    bounded(async () => {
      const stats = await statfs(ctx.config.dataDir, { bigint: true });
      const bytes = Number(stats.bavail * stats.bsize);
      return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
    }, null),
    bounded((signal) => backups(ctx, now, signal), {
      lastBackupAt: null,
      backupState: ctx.config.backupEnabled ? 'error' : 'disabled',
      invalid: false,
    }),
  ]);
  if (backup.invalid) observeInvalidBackup();
  const version = systemSnapshotSchema.shape.version.safeParse(VERSION);
  const node = systemSnapshotSchema.shape.node.safeParse(process.versions.node);
  return {
    version: version.success ? version.data : null,
    revision: REVISION,
    node: node.success ? node.data : null,
    platform,
    environment: env,
    db,
    ...git,
    freeBytes,
    backupEnabled: ctx.config.backupEnabled,
    lastBackupAt: backup.lastBackupAt,
    backupState: backup.backupState,
  };
}
