/** Low-level SQLite helpers for backup and restore (PLAN 13, AP 6.3). */
import Database from 'better-sqlite3';

/**
 * Consistent copy of a database with SQLite's online backup API; safe while others write. The source
 * is an open client or a file. The copy is a single file without `-wal`/`-shm` companions.
 */
export async function snapshotDatabase(
  source: Database.Database | string,
  target: string,
): Promise<void> {
  const client =
    typeof source === 'string' ? new Database(source, { fileMustExist: true }) : source;
  try {
    await client.backup(target);
  } finally {
    if (typeof source === 'string') client.close();
  }
  const copy = new Database(target, { fileMustExist: true });
  try {
    copy.pragma('journal_mode = DELETE');
  } finally {
    copy.close();
  }
}

/** True if another connection (a running server) has the database file open. */
export function isDatabaseInUse(file: string): boolean {
  const client = new Database(file, { fileMustExist: true, timeout: 0 });
  try {
    // In WAL mode an exclusive lock is only granted when no other connection exists.
    client.pragma('locking_mode = EXCLUSIVE');
    client.exec('BEGIN EXCLUSIVE; COMMIT');
    return false;
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    if (code.startsWith('SQLITE_BUSY')) return true;
    // A damaged file is a reason to restore, not to refuse.
    if (code === 'SQLITE_NOTADB' || code.startsWith('SQLITE_CORRUPT')) return false;
    throw error;
  } finally {
    client.close();
  }
}
