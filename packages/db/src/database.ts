import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from './schema/index.ts';

/** Database handle or transaction; repositories accept both. */
export type Db = BaseSQLiteDatabase<'sync', unknown, typeof schema>;
export type DatabaseHandle = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

const MIGRATIONS = fileURLToPath(new URL('../drizzle', import.meta.url));

/** The database was written by a newer version than the code that tries to open it. */
export class DatabaseTooNewError extends Error {
  readonly code = 'database_too_new';
  readonly applied: number;
  readonly expected: number;
  constructor(applied: number, expected: number, subject: 'database' | 'backup' = 'database') {
    super(
      subject === 'backup'
        ? `Die Sicherung stammt von einer neueren Version als diese Programmversion (Schema ${applied} > ${expected}). ` +
            'Nichts geändert. Die neuere Version verwenden, siehe docs/upgrade.md („Rückweg“); ' +
            'nur im Ausnahmefall mit --force-newer erzwingen.'
        : 'Die Datenbank stammt von einer neueren Version als diese Programmversion ' +
            `(Schema ${applied} > ${expected}). Zum Zurückgehen die Sicherung vor dem Update ` +
            'einspielen, siehe docs/upgrade.md („Rückweg“), oder die neuere Version starten.',
    );
    this.name = 'DatabaseTooNewError';
    this.applied = applied;
    this.expected = expected;
  }
}

/** Throws `DatabaseTooNewError` if the applied migrations are newer than the code's journal. */
export function assertNotNewer(client: Database.Database): void {
  const table = client
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  if (!table) return;
  const { expected, applied } = migrationStatus(client);
  if (applied !== null && applied > expected) throw new DatabaseTooNewError(applied, expected);
}

export interface OpenDatabaseOptions {
  /** Skip the downgrade guard (restore with `--force-newer`). Newer migrations are left as they are. */
  allowNewer?: boolean;
}

/** Opens (and creates) the database file and applies pending migrations. `:memory:` for tests. */
export function openDatabase(file: string, options: OpenDatabaseOptions = {}): DatabaseHandle {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const client = new Database(file);
  try {
    client.pragma('journal_mode = WAL');
    client.pragma('busy_timeout = 5000');
    if (!options.allowNewer) assertNotNewer(client);
  } catch (error) {
    client.close();
    throw error;
  }
  const db = drizzle(client, { schema });
  let snapshot: string | null = null;
  try {
    snapshot = snapshotBeforeMigration(client, file);
    // Table rebuilds in migrations must not trigger cascades, so foreign keys are enabled afterwards.
    client.pragma('foreign_keys = OFF');
    migrate(db, { migrationsFolder: MIGRATIONS });
    const broken = client.pragma('foreign_key_check') as unknown[];
    if (broken.length > 0) throw new Error(`Migration left ${broken.length} broken foreign keys`);
  } catch (error) {
    client.close();
    // A failing statement rolls back by itself, broken references are only seen after the commit.
    if (snapshot) restoreSnapshot(snapshot, file);
    throw error;
  }
  client.pragma('foreign_keys = ON');
  return db;
}

const SNAPSHOT_DIR = 'pre-migration';
const SNAPSHOTS_KEPT = 3;

/** Copies an existing database next to itself before pending migrations change it. */
function snapshotBeforeMigration(client: Database.Database, file: string): string | null {
  if (file === ':memory:') return null;
  const known = client
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  if (!known) return null;
  const { applied, expected } = migrationStatus(client);
  if (applied === null || applied >= expected) return null;
  const dir = join(dirname(file), SNAPSHOT_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, `${applied}-${Date.now()}.db`);
  client.prepare('VACUUM INTO ?').run(target);
  chmodSync(target, 0o600);
  const old = readdirSync(dir)
    .filter((name) => /^\d+-\d+\.db$/.test(name))
    .sort((a, b) => Number(b.split(/[-.]/)[1]) - Number(a.split(/[-.]/)[1]))
    .slice(SNAPSHOTS_KEPT);
  for (const name of old) rmSync(join(dir, name), { force: true });
  return target;
}

function restoreSnapshot(snapshot: string, file: string): void {
  if (!existsSync(snapshot)) return;
  for (const suffix of ['-wal', '-shm']) rmSync(file + suffix, { force: true });
  copyFileSync(snapshot, file);
}

/**
 * Timestamp (`when`) of the newest migration in the journal versus the newest one recorded in
 * drizzle's bookkeeping table. Drizzle records one row per run, so rows cannot be counted.
 */
export function migrationStatusExpected(): number {
  return readJournalMax();
}

function readJournalMax(): number {
  const journal = JSON.parse(readFileSync(`${MIGRATIONS}/meta/_journal.json`, 'utf8')) as {
    entries: { when: number }[];
  };
  return Math.max(0, ...journal.entries.map((e) => e.when));
}

export function migrationStatus(client: Database.Database): {
  expected: number;
  applied: number | null;
} {
  const row = client.prepare('SELECT max(created_at) AS at FROM __drizzle_migrations').get() as {
    at: number | null;
  };
  return { expected: readJournalMax(), applied: row.at };
}
