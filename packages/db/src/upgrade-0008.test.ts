/** Upgrade from migration 0008 (0009): existing comments join the full text index. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openDatabase } from './database.ts';
import { createRepositories } from './repositories/index.ts';
import { createOldDatabase } from './upgrade-fixture.ts';

test('0008 database gets its comments into the search index and keeps it current', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-upgrade-'));
  const file = join(dir, 'data.db');
  try {
    createOldDatabase(file, 8, (client) => {
      client.exec(`
        INSERT INTO projects (id, created_at, updated_at, slug, name, sort) VALUES ('p','t','t','demo','Demo','a0');
        INSERT INTO columns (id, created_at, updated_at, project_id, name, role, sort) VALUES ('k','t','t','p','Todo','todo','a0');
        INSERT INTO cards (id, created_at, updated_at, project_id, column_id, number, title, sort)
          VALUES ('c','t','t','p','k',1,'One','a0'), ('d','t','t','p','k',2,'Two','a1');
        INSERT INTO card_comments (id, created_at, updated_at, card_id, author, body, kind) VALUES
          ('m1','t','t','c','user:x','The walrus was seen on Friday','comment'),
          ('m2','t','t','d','agent:y','Which harbour do you mean?','question');
      `);
    });
    const db = openDatabase(file);
    const repos = createRepositories(db);
    const q = (needle: string) =>
      repos.cards.page({ q: needle, visible_projects: null }).rows.map((r) => r.card.id);
    expect(q('walrus')).toEqual(['c']);
    expect(q('harbour')).toEqual(['d']);
    // Below three characters the index cannot help, the scan finds comments too.
    expect(q('wa')).toEqual(['c']);
    // Visibility applies to comment matches like to everything else.
    expect(repos.cards.page({ q: 'walrus', visible_projects: ['other'] }).rows).toEqual([]);

    repos.cardComments.update('m1', { body: 'Nothing to report' });
    expect(q('walrus')).toEqual([]);
    expect(q('to repo')).toEqual(['c']);
    const added = repos.cardComments.create({ card_id: 'd', author: 'user:x', body: 'zyxwv' });
    expect(q('yxw')).toEqual(['d']);
    repos.cardComments.delete(added.id);
    expect(q('yxw')).toEqual([]);
    db.$client.exec('VACUUM');
    expect(q('harbour')).toEqual(['d']);
    // Deleting a card removes its comments and their index entries.
    repos.cards.delete('c');
    repos.cards.delete('d');
    expect(db.$client.prepare('SELECT count(*) AS n FROM search_docs').get()).toEqual({ n: 0 });
    db.$client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
