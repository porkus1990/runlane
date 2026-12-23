/** Test helper: a database file as an older release left it (migrations up to `lastIdx`). */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';

const drizzleDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'drizzle');

/** Creates `file` at the schema of migration `lastIdx` and hands the raw handle to `seed`. */
export function createOldDatabase(
  file: string,
  lastIdx: number,
  seed: (client: Database.Database) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), 'rl-old-'));
  try {
    const old = join(dir, 'migrations');
    cpSync(drizzleDir, old, { recursive: true });
    const journalPath = join(old, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { idx: number }[];
    };
    writeFileSync(
      journalPath,
      JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= lastIdx) }),
    );
    const client = new Database(file);
    try {
      migrate(drizzle(client), { migrationsFolder: old });
      seed(client);
    } finally {
      client.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
