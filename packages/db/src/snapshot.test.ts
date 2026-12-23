/** A pending migration never runs without a copy of the database next to it. */
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openDatabase } from './database.ts';
import { createOldDatabase } from './upgrade-fixture.ts';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-snapshot-'));
  file = join(dir, 'data.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const user =
  "INSERT INTO users (id, created_at, updated_at, email, name, password_hash, role, passkeys) VALUES ('u1','t','t','a@example.org','A','h','owner','[]')";

test('an upgrade leaves a private copy of the old state', () => {
  createOldDatabase(file, 6, (client) => client.prepare(user).run());
  openDatabase(file).$client.close();
  const [name, ...more] = readdirSync(join(dir, 'pre-migration'));
  expect(more).toEqual([]);
  const path = join(dir, 'pre-migration', name!);
  expect(statSync(path).mode & 0o077).toBe(0);
  const copy = new Database(path, { readonly: true });
  expect(copy.prepare('SELECT count(*) FROM users').pluck().get()).toBe(1);
  expect(copy.pragma('table_info(users)')).not.toContainEqual(
    expect.objectContaining({ name: 'deleted_at' }),
  );
  copy.close();
});

test('new and current databases are not copied', () => {
  openDatabase(file).$client.close();
  openDatabase(file).$client.close();
  expect(existsSync(join(dir, 'pre-migration'))).toBe(false);
});

test('a failed upgrade leaves the old state in place', () => {
  createOldDatabase(file, 6, (client) => {
    client.prepare(user).run();
    // A row without its parent: only the check after the migration notices it.
    client.pragma('foreign_keys = OFF');
    client
      .prepare(
        "INSERT INTO sessions (id, created_at, updated_at, user_id, token_hash, expires_at) VALUES ('s1','t','t','gone','x','t')",
      )
      .run();
  });
  expect(() => openDatabase(file)).toThrow(/broken foreign keys/);
  const client = new Database(file, { readonly: true });
  expect(client.pragma('table_info(users)')).not.toContainEqual(
    expect.objectContaining({ name: 'deleted_at' }),
  );
  expect(client.prepare('SELECT count(*) FROM users').pluck().get()).toBe(1);
  client.close();
});
