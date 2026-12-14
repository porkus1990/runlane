/** Daily automatic backup, seven are kept (D-77). */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseHandle } from '@werkbank/db';
import { createBackup } from './create.ts';
import { listBackups, type BackupEntry } from './files.ts';

export const KEEP_AUTOMATIC = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_MS = 60 * 60 * 1000;

export interface ScheduledBackupOptions {
  dataDir: string;
  backupDir: string;
  client: DatabaseHandle['$client'];
  now?: Date;
}

/**
 * Creates a backup if the newest automatic one is a day old, then removes the surplus. Called often
 * instead of at a fixed time, so a backup missed while the machine was off is made up for.
 */
export async function runScheduledBackup({
  now = new Date(),
  ...options
}: ScheduledBackupOptions): Promise<BackupEntry | null> {
  const newest = listBackups(options.backupDir).find((b) => b.manifest.kind === 'auto');
  if (newest && now.getTime() - Date.parse(newest.manifest.created_at) < DAY_MS) return null;
  const created = await createBackup({ ...options, kind: 'auto', now });
  prune(options.backupDir, now);
  return created;
}

/** Manual backups are never removed. */
function prune(backupDir: string, now: Date): void {
  const automatic = listBackups(backupDir).filter((b) => b.manifest.kind === 'auto');
  for (const old of automatic.slice(KEEP_AUTOMATIC)) {
    rmSync(old.path, { recursive: true, force: true });
  }
  // Left over from a crash during an earlier automatic backup.
  if (!existsSync(backupDir)) return;
  for (const name of readdirSync(backupDir)) {
    if (!name.startsWith('auto-') || !name.endsWith('.partial')) continue;
    const path = join(backupDir, name);
    if (now.getTime() - statSync(path).mtimeMs > STALE_MS) {
      rmSync(path, { recursive: true, force: true });
    }
  }
}
