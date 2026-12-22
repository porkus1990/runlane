import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as f from '@werkbank/shared/fixtures/entities';
import * as s from '@werkbank/shared';
import { openDatabase, type DatabaseHandle } from './database.ts';
import { createRepositories, type Repositories } from './repositories/index.ts';
import { seedDemo } from './seed.ts';

let db: DatabaseHandle;
let repos: Repositories;

beforeEach(() => {
  db = openDatabase(':memory:');
  repos = createRepositories(db);
});
afterEach(() => db.$client.close());

describe('migrations', () => {
  test('create every table of PLAN 5 on an empty database and are idempotent', () => {
    const dir = mkdtempSync(join(process.env['TMPDIR'] ?? tmpdir(), 'werkbank-db-'));
    try {
      const file = join(dir, 'nested', 'werkbank.db');
      openDatabase(file).$client.close();
      const again = openDatabase(file);
      const tables = again.$client
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .pluck()
        .all();
      again.$client.close();
      expect(tables.filter((name) => !String(name).startsWith('_'))).toEqual([
        'api_tokens',
        'approvals',
        'attachments',
        'audit_log',
        'card_comments',
        'card_events',
        'cards',
        'columns',
        'connections',
        'identities',
        'jobs',
        'memberships',
        'plugins',
        'project_repos',
        'projects',
        'run_events',
        'runner_pairings',
        'runners',
        'runs',
        'secrets',
        'sessions',
        'settings',
        'users',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('repositories', () => {
  test('CRUD for every entity, rows match the shared schemas', () => {
    // Insert order respects foreign keys.
    const cases = [
      [repos.users, s.userSchema, f.userFixture, { name: 'Neu' }],
      [repos.sessions, s.sessionSchema, f.sessionFixture, { token_hash: 'x' }],
      [repos.apiTokens, s.apiTokenSchema, f.apiTokenFixture, { name: 'Neu' }],
      [repos.settings, s.settingSchema, f.settingFixture, { value: null }],
      [repos.secrets, s.secretSchema, f.secretFixture, { key_version: 2 }],
      [repos.connections, s.connectionSchema, f.connectionFixture, { status: 'ok' }],
      [repos.projects, s.projectSchema, f.projectFixture, { name: 'Neu' }],
      [repos.projectRepos, s.projectRepoSchema, f.projectRepoFixture, { primary: false }],
      [repos.columns, s.columnSchema, f.columnFixture, { collapsed: true }],
      [repos.cards, s.cardSchema, f.cardFixture, { labels: ['neu'] }],
      [repos.cardComments, s.cardCommentSchema, f.cardCommentFixture, { body: 'Neu' }],
      [repos.cardEvents, s.cardEventSchema, f.cardEventFixture, { type: 'edited' }],
      [repos.runners, s.runnerSchema, f.runnerFixture, { status: 'online' }],
      [repos.runs, s.runSchema, f.runFixture, { status: 'claimed' }],
      [repos.runEvents, s.runEventSchema, f.runEventFixture, { seq: 5 }],
      [repos.approvals, s.approvalSchema, f.approvalFixture, { status: 'approved' }],
      [repos.jobs, s.jobSchema, f.jobFixture, { attempts: 1 }],
      [repos.attachments, s.attachmentSchema, f.attachmentFixture, { filename: 'neu.png' }],
      [repos.plugins, s.pluginSchema, f.pluginFixture, { enabled: true }],
      [repos.auditLog, s.auditLogSchema, f.auditLogFixture, { target: 'x' }],
    ] as const;

    for (const [repo, schema, fixture, patch] of cases) {
      // The repositories differ in row type; the loop treats them structurally.
      const r = repo as unknown as {
        create(v: object): { id: string };
        get(id: string): object | undefined;
        list(): object[];
        update(id: string, v: object): object | undefined;
      };
      const created = r.create(fixture);
      expect(schema.parse(r.get(created.id))).toBeTruthy();
      expect(r.list()).toHaveLength(1);
      expect(r.update(created.id, patch)).toMatchObject(patch);
      expect(schema.parse(r.get(created.id))).toBeTruthy();
    }

    for (const [repo] of [...cases].reverse()) {
      for (const row of repo.list()) expect(repo.delete(row.id)).toBe(true);
      expect(repo.list()).toHaveLength(0);
    }
  });

  test('card numbers are never reused and cards are appended to their column', () => {
    const project = repos.projects.create({ slug: 'p', name: 'P', sort: 'a0' });
    const column = repos.columns.create({
      project_id: project.id,
      name: 'S',
      role: 'todo',
      sort: 'a0',
    });
    const values = { project_id: project.id, column_id: column.id, title: 't' };
    const first = repos.cards.create(values);
    const second = repos.cards.create(values);
    expect(second.sort > first.sort).toBe(true);
    repos.cards.delete(second.id);
    expect(repos.cards.create(values).number).toBe(3);
  });

  test('deleting a project removes its board, a column with cards is protected', () => {
    seedDemo(db);
    const project = repos.projects.findBySlug('demo')!;
    const card = repos.cards.listByProject(project.id)[0]!;
    expect(() => repos.columns.delete(card.column_id)).toThrow();
    expect(repos.projects.delete(project.id)).toBe(true);
    expect(repos.cards.list()).toHaveLength(0);
    expect(repos.columns.list()).toHaveLength(0);
    expect(repos.cardComments.list()).toHaveLength(0);
  });

  test('settings fall back to defaults', () => {
    expect(repos.settings.getValue('timezone')).toBe('Europe/Berlin');
    repos.settings.setValue('timezone', 'UTC');
    repos.settings.setValue('default_runner', null);
    expect(repos.settings.getValue('timezone')).toBe('UTC');
    expect(repos.settings.getValue('default_runner')).toBeNull();
  });

  test('seed creates a valid demo workspace once', () => {
    expect(seedDemo(db)).toBe(true);
    expect(seedDemo(db)).toBe(false);
    for (const card of repos.cards.list()) s.cardSchema.parse(card);
    for (const column of repos.columns.list()) s.columnSchema.parse(column);
    expect(repos.columns.list()).toHaveLength(s.DEFAULT_COLUMNS.length);
  });
});
