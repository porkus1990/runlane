/** Upgrade from the last release (migration 0008): old comments stay readable, without a code. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openDatabase } from './database.ts';
import { createRepositories } from './repositories/index.ts';
import { createOldDatabase } from './upgrade-fixture.ts';

test('comments of an older release keep their words and gain empty code columns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-upgrade-'));
  const file = join(dir, 'data.db');
  try {
    createOldDatabase(file, 8, (client) => {
      client.exec(`
        INSERT INTO projects (id, created_at, updated_at, slug, name, sort) VALUES ('p','t','t','demo','Demo','a0');
        INSERT INTO columns (id, created_at, updated_at, project_id, name, role, sort) VALUES ('k','t','t','p','Bereit','ready','a0');
        INSERT INTO cards (id, created_at, updated_at, project_id, column_id, number, title, sort)
          VALUES ('c','t','t','p','k',1,'One','a0');
        INSERT INTO card_comments (id, created_at, updated_at, card_id, author, body, kind)
          VALUES ('m','t','t','c','system','Lauf fehlgeschlagen.','comment');
      `);
    });
    const db = openDatabase(file);
    const repos = createRepositories(db);
    expect(repos.cardComments.get('m')).toMatchObject({
      body: 'Lauf fehlgeschlagen.',
      code: null,
      params: null,
    });
    expect(repos.columns.get('k')!.name).toBe('Bereit');
    db.$client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
