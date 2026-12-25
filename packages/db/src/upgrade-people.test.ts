/** Upgrade from the schema before devices per account: the delivery log and settings survive. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openDatabase } from './database.ts';
import { createRepositories } from './repositories/index.ts';
import { createOldDatabase } from './upgrade-fixture.ts';

test('a filled 0010 database keeps devices, waiting messages and assignees', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rl-upgrade-'));
  const file = join(dir, 'data.db');
  try {
    createOldDatabase(file, 10, (client) => {
      client.exec(`
        INSERT INTO users (id, created_at, updated_at, email, name, password_hash, role)
          VALUES ('u','t','t','owner@example.org','Owner','x','owner');
        INSERT INTO projects (id, created_at, updated_at, slug, name, sort) VALUES ('p','t','t','demo','Demo','a0');
        INSERT INTO columns (id, created_at, updated_at, project_id, name, role, sort) VALUES ('k','t','t','p','Todo','todo','a0');
        INSERT INTO cards (id, created_at, updated_at, project_id, column_id, number, title, sort, assignee)
          VALUES ('c','t','t','p','k',1,'One','a0','user:u'), ('d','t','t','p','k',2,'Two','a1','agent:default');
        INSERT INTO settings (id, created_at, updated_at, key, value)
          VALUES ('s','t','t','push_subscriptions','[{"label":"phone"}]');
        INSERT INTO notification_deliveries (id, created_at, updated_at, channel, event_kind, next_attempt_at)
          VALUES ('n','t','t','push','done','2026-01-01T00:00:00.000Z');
      `);
    });
    const db = openDatabase(file);
    const repos = createRepositories(db);
    expect(repos.notificationDeliveries.get('n')).toMatchObject({ user_id: null });
    expect(repos.cards.get('c')?.assignee).toBe('user:u');
    expect(repos.cards.get('d')?.assignee).toBe('agent:default');
    expect(repos.settings.findByKey('push_subscriptions')?.value).toEqual([{ label: 'phone' }]);
    expect(repos.pushDevices.userIds()).toEqual([]);
    expect(repos.access.people('p')).toEqual([{ id: 'u', name: 'Owner' }]);
    db.$client.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
