/** Low-level SQLite helpers for backup and restore (PLAN 13, AP 6.3). */
import Database from 'better-sqlite3';
import { migrationStatus } from './database.ts';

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

/** Read-only inventory for cold moves. A new release may not migrate the source as a side effect. */
export function moveInventory(file: string) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (
      db.pragma('integrity_check', { simple: true }) !== 'ok' ||
      (db.pragma('foreign_key_check') as unknown[]).length
    )
      throw new Error('Datenbank oder Verknüpfungen beschädigt.');
    const counts = Object.fromEntries(
      ['users', 'projects', 'project_repos', 'cards', 'runs', 'approvals', 'jobs', 'secrets'].map(
        (table) => [
          table,
          db
            .prepare('SELECT count(*) FROM ' + table)
            .pluck()
            .get() as number,
        ],
      ),
    );
    const active = db
      .prepare(
        "SELECT count(*) FROM runs WHERE status in ('preparing','running','claimed','needs_input','awaiting_approval')",
      )
      .pluck()
      .get() as number;
    const queued = db
      .prepare("SELECT count(*) FROM runs WHERE status='queued'")
      .pluck()
      .get() as number;
    const paused =
      db.prepare("SELECT value FROM settings WHERE key='automation_paused'").pluck().get() ===
      'true';
    return { counts, active, queued, paused };
  } finally {
    db.close();
  }
}

/** Schema version (newest applied migration) of a database file, without opening it for writing. */
export function readSchemaVersion(file: string): number | null {
  const client = new Database(file, { fileMustExist: true, readonly: true });
  try {
    const table = client
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
      .get();
    return table ? migrationStatus(client).applied : null;
  } finally {
    client.close();
  }
}

/** Compare the replaced database without upgrading it or bringing credentials
 * back into the restored instance. Unsupported old schemas require review. */
export function effectsSince(file: string, since: string): string[] {
  const prior = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const effects: string[] = [];
    for (const [table, kind, confirmed] of [
      ['notification_deliveries', 'notification', "status='sent'"],
      [
        'work_operations',
        'operation',
        "state IN ('confirmed','sent','submitted','reconcile','pending','uncertain')",
      ],
      ['runs', 'run', "status='succeeded'"],
      ['settings', 'flow', "key LIKE 'flow.send.%' AND json_extract(value,'$')='done'"],
      [
        'card_events',
        'receipt',
        "type IN ('external_confirmed','external_resolved','automation.pull_verified')",
      ],
    ] as const) {
      if (!prior.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
        continue;
      const rows = prior
        .prepare('SELECT id FROM ' + table + ' WHERE updated_at>=? AND ' + confirmed)
        .all(since) as { id: string }[];
      for (const row of rows) effects.push(kind + ':' + row.id);
    }
    return effects;
  } finally {
    prior.close();
  }
}
