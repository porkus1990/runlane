import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** A separate SQLite writer lock is held for the life of the scheduler. No stale PID files. */
export function lockServer(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = new Database(join(directory, '.server-lock.sqlite'), { timeout: 0 });
  try {
    lock.exec('BEGIN IMMEDIATE');
  } catch (error) {
    lock.close();
    if ((error as { code?: string }).code === 'SQLITE_BUSY')
      throw new Error('Dieses Datenverzeichnis wird bereits verwendet.', { cause: error });
    throw error;
  }
  return () => lock.close();
}
