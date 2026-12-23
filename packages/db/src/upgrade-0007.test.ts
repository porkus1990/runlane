/**
 * Upgrade from migration 0007 (0008): approval indexes, the full text index filled from existing
 * rows and the processed-event marks moved out of `settings`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openDatabase } from './database.ts';
import { createRepositories } from './repositories/index.ts';
import { createOldDatabase } from './upgrade-fixture.ts';

test('0007 database gets indexes, a filled search index and moved event marks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-upgrade-'));
  const file = join(dir, 'data.db');
  try {
    createOldDatabase(file, 7, (client) => {
      client.exec(`
        INSERT INTO projects (id, created_at, updated_at, slug, name, sort) VALUES ('p','t','t','demo','Demo','a0');
        INSERT INTO columns (id, created_at, updated_at, project_id, name, role, sort) VALUES ('k','t','t','p','Todo','todo','a0');
        INSERT INTO cards (id, created_at, updated_at, project_id, column_id, number, title, body, acceptance, sort)
          VALUES ('c','t','t','p','k',1,'Old title','Ancient body text','Accept when green','a0');
        INSERT INTO runs (id, created_at, updated_at, card_id, attempt, executor, prompt, result)
          VALUES ('r','t','t','c',1,'claude-code','','{"summary":"Finished the migration"}');
        INSERT INTO run_events (id, created_at, updated_at, run_id, seq, type, payload)
          VALUES ('e','t','t','r',0,'message','{"text":"Hidden needle in history"}');
        INSERT INTO settings (id, created_at, updated_at, key, value) VALUES
          ('s1','t','t','stripe.event.abc','true'),
          ('s2','t','t','automation.inbox.def','{"card_id":"c","digest":"d"}'),
          ('s3','t','t','automation_paused','true');
      `);
    });
    const db = openDatabase(file);
    const repos = createRepositories(db);
    const q = (needle: string) =>
      repos.cards.page({ q: needle, visible_projects: null }).rows.map((r) => r.card.id);
    const runs = (needle: string) =>
      repos.runs.page({ q: needle, limit: 5 }).rows.map((r) => r.run.id);
    expect(q('ncient bod')).toEqual(['c']);
    expect(q('when gre')).toEqual(['c']);
    expect(q('demo-1')).toEqual(['c']);
    expect(runs('the migr')).toEqual(['r']);
    expect(runs('edle in')).toEqual(['r']);
    expect(repos.eventMarks.findByKey('stripe.event.abc')?.value).toBe(true);
    expect(repos.eventMarks.findByKey('automation.inbox.def')?.value).toEqual({
      card_id: 'c',
      digest: 'd',
    });
    const left = repos.settings.list().map((s) => s.key);
    expect(left).toEqual(['automation_paused']);
    const indexes = db.$client
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'approvals'")
      .all() as { name: string }[];
    expect(indexes.map((i) => i.name)).toEqual(
      expect.arrayContaining(['approvals_run', 'approvals_card']),
    );

    // The triggers keep the index current: update, delete and cascade.
    repos.cards.update('c', { body: 'Fresh wording' });
    expect(q('ncient bod')).toEqual([]);
    expect(q('sh word')).toEqual(['c']);
    repos.runEvents.create({ run_id: 'r', seq: 1, type: 'message', payload: { text: 'zyxwv' } });
    expect(runs('yxw')).toEqual(['r']);
    db.$client.exec('VACUUM');
    expect(runs('yxw')).toEqual(['r']);
    repos.cards.delete('c');
    expect(db.$client.prepare('SELECT count(*) AS n FROM search_docs').get()).toEqual({ n: 0 });
    db.$client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
