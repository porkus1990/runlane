/** Upgrade from the last release (migration 0012): links on the old default follow `runlane_leads`. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openDatabase } from './database.ts';
import { createRepositories } from './repositories/index.ts';
import { createOldDatabase } from './upgrade-fixture.ts';

test('manual links become runlane_leads, chosen rules and new links are as expected', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-upgrade-'));
  const file = join(dir, 'data.db');
  try {
    createOldDatabase(file, 12, (client) => {
      client.exec(`
        INSERT INTO projects (id, created_at, updated_at, slug, name, sort) VALUES ('p','t','t','demo','Demo','a0');
        INSERT INTO sync_sources (id, created_at, updated_at, connector, name) VALUES ('s','t','t','fake','Fake');
        INSERT INTO sync_boards (id, created_at, updated_at, source_id, external_board_id, name, last_seen_at)
          VALUES ('b1','t','t','s','one','One','t'), ('b2','t','t','s','two','Two','t'),
                 ('b3','t','t','s','three','Three','t');
        INSERT INTO sync_links (id, created_at, updated_at, source_id, board_id, project_id, mapping)
          VALUES ('l1','t','t','s','b1','p','{}');
        INSERT INTO sync_links (id, created_at, updated_at, source_id, board_id, project_id, mapping, conflict_rule)
          VALUES ('l2','t','t','s','b2','p','{}','latest_wins');
      `);
    });
    const db = openDatabase(file);
    const repos = createRepositories(db);
    expect(repos.syncLinks.get('l1')!.conflict_rule).toBe('runlane_leads');
    expect(repos.syncLinks.get('l2')!.conflict_rule).toBe('latest_wins');
    const fresh = repos.syncLinks.create({
      source_id: 's',
      board_id: 'b3',
      project_id: 'p',
      mapping: repos.syncLinks.get('l1')!.mapping,
    });
    expect(fresh.conflict_rule).toBe('runlane_leads');
    db.$client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
