/** Upgrade from migration 0006 (HD-2 adds `users.deleted_at`): existing data survives. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, test } from 'vitest';
import { openDatabase } from './database.ts';

const drizzleDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'drizzle');

test('0006 database with users migrates up and keeps its rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-upgrade-'));
  try {
    // A copy of the migrations that stops at 0006, as an installation before HD-2 would have it.
    const old = join(dir, 'old');
    cpSync(drizzleDir, old, { recursive: true });
    const journalPath = join(old, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    const kept = journal.entries.filter((e) => e.idx <= 6);
    expect(kept.at(-1)!.tag.startsWith('0006')).toBe(true);
    expect(journal.entries.length).toBeGreaterThan(kept.length);
    writeFileSync(journalPath, JSON.stringify({ ...journal, entries: kept }));

    const file = join(dir, 'data.db');
    const client = new Database(file);
    migrate(drizzle(client), { migrationsFolder: old });
    client
      .prepare(
        "INSERT INTO users (id, created_at, updated_at, email, name, password_hash, role, passkeys) VALUES ('u1','t','t','a@example.org','A','h','owner','[]')",
      )
      .run();
    client.close();

    const db = openDatabase(file);
    const row = db.$client.prepare('SELECT email, deleted_at FROM users WHERE id = ?').get('u1');
    db.$client.close();
    expect(row).toEqual({ email: 'a@example.org', deleted_at: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
