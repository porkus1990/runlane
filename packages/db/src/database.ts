import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from './schema/index.ts';

/** Database handle or transaction; repositories accept both. */
export type Db = BaseSQLiteDatabase<'sync', unknown, typeof schema>;
export type DatabaseHandle = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

const MIGRATIONS = fileURLToPath(new URL('../drizzle', import.meta.url));

/** Opens (and creates) the database file and applies pending migrations. `:memory:` for tests. */
export function openDatabase(file: string): DatabaseHandle {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const client = new Database(file);
  client.pragma('journal_mode = WAL');
  client.pragma('busy_timeout = 5000');
  const db = drizzle(client, { schema });
  // Table rebuilds in migrations must not trigger cascades, so foreign keys are enabled afterwards.
  client.pragma('foreign_keys = OFF');
  migrate(db, { migrationsFolder: MIGRATIONS });
  const broken = client.pragma('foreign_key_check') as unknown[];
  if (broken.length > 0) throw new Error(`Migration left ${broken.length} broken foreign keys`);
  client.pragma('foreign_keys = ON');
  return db;
}
