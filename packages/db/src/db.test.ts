import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as f from '@runlane/shared/fixtures/entities';
import * as s from '@runlane/shared';
import { openDatabase, type DatabaseHandle } from './database.ts';
import { createRepositories, type Repositories } from './repositories/index.ts';
import { seedDemo } from './seed.ts';
import * as schema from './schema/index.ts';

let db: DatabaseHandle;
let repos: Repositories;

beforeEach(() => {
  db = openDatabase(':memory:');
  repos = createRepositories(db);
});
afterEach(() => db.$client.close());

/** Full text index of migrations 0008 and 0009 (virtual tables with their shadow tables). */
const searchTables = [
  ...['', '_config', '_data', '_docsize', '_idx'].map((s) => `search_cards_fts${s}`),
  ...['', '_config', '_data', '_docsize', '_idx'].map((s) => `search_comments_fts${s}`),
  'search_docs',
  ...['', '_config', '_data', '_docsize', '_idx'].map((s) => `search_runs_fts${s}`),
];

describe('migrations', () => {
  test('D04 preserves existing planning attempts when upgrading from migration 0005', () => {
    const dir = mkdtempSync(join(process.env['TMPDIR'] ?? tmpdir(), 'werkbank-handoffs-'));
    try {
      const file = join(dir, 'legacy.db');
      const legacyMigrations = join(dir, 'drizzle');
      const source = new URL('../drizzle/', import.meta.url);
      mkdirSync(join(legacyMigrations, 'meta'), { recursive: true });
      const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', source), 'utf8'));
      journal.entries = journal.entries.filter(({ idx }: { idx: number }) => idx <= 5);
      for (const { tag } of journal.entries) {
        copyFileSync(new URL(tag + '.sql', source), join(legacyMigrations, tag + '.sql'));
      }
      writeFileSync(join(legacyMigrations, 'meta', '_journal.json'), JSON.stringify(journal));
      const legacy = new Database(file);
      try {
        const database = drizzle(legacy, { schema });
        migrate(database, { migrationsFolder: legacyMigrations });
        const before = createRepositories(database);
        const project = before.projects.create(f.projectFixture);
        const runner = before.runners.create({
          ...f.runnerFixture,
          kind: 'embedded',
          token_id: null,
        });
        const column = before.columns.create({ ...f.columnFixture, project_id: project.id });
        const card = before.cards.create({
          ...f.cardFixture,
          project_id: project.id,
          column_id: column.id,
        });
        // Plain SQL: the repository already writes columns that this old schema does not have.
        const run = { id: 'legacy-run' };
        legacy
          .prepare(
            `INSERT INTO runs (id, created_at, updated_at, card_id, attempt, status, runner_id, executor, prompt)
             VALUES (?, 't', 't', ?, 1, 'succeeded', ?, 'fake', '')`,
          )
          .run(run.id, card.id, runner.id);
        const plan = before.plans.create({
          project_id: project.id,
          current_revision: 1,
          state: 'started',
        });
        const revision = before.plans.revisions.create({
          plan_id: plan.id,
          revision: 1,
          draft: {
            request: 'Fixture',
            risks: [],
            questions: [],
            context_refs: [],
            parallelism: null,
            requirements: [],
          },
          resolved_refs: [],
          price_version: [],
        });
        const step = before.plans.steps.create({
          revision_id: revision.id,
          key: 'A',
          position: 0,
          card_id: card.id,
          data: {
            key: 'A',
            title: 'Fixture',
            description: 'Fixture',
            role: 'planner',
            executor: 'fake',
            model: 'fixture',
            phase: 'planning',
            estimate: {
              minutes: 1,
              attempts: 1,
              input_units: null,
              output_units: null,
              tool_units: null,
            },
            criteria: ['Recorded'],
            check_command: 'npm test',
            paths: [],
          },
        });
        legacy
          .prepare(
            "INSERT INTO plan_step_attempts (id, created_at, updated_at, plan_step_id, run_id, runner_id, attempt_no, requested_by) VALUES ('attempt', '2020-01-01', '2020-01-01', ?, ?, ?, 1, 'user:fixture')",
          )
          .run(step.id, run.id, runner.id);
      } finally {
        legacy.close();
      }
      const updated = openDatabase(file);
      try {
        expect(createRepositories(updated).plans.attempts.get('attempt')).toMatchObject({
          attempt_no: 1,
          requested_by: 'user:fixture',
          handoff_inputs: null,
          inputs_received_at: null,
          inputs_used_at: null,
        });
      } finally {
        updated.$client.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('create every table of PLAN 5 on an empty database and are idempotent', () => {
    const dir = mkdtempSync(join(process.env['TMPDIR'] ?? tmpdir(), 'runlane-db-'));
    try {
      const file = join(dir, 'nested', 'runlane.db');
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
        'auth_pending',
        'automation_policies',
        'budget_holds',
        'card_comments',
        'card_events',
        'cards',
        'columns',
        'connections',
        'cost_entries',
        'cost_incidents',
        'event_marks',
        'identities',
        'jobs',
        'login_attempts',
        'memberships',
        'notification_deliveries',
        'notification_prefs',
        'password_resets',
        'plan_edges',
        'plan_handoffs',
        'plan_revisions',
        'plan_step_attempts',
        'plan_steps',
        'planning_operations',
        'plans',
        'plugins',
        'price_versions',
        'project_knowledge',
        'project_repos',
        'projects',
        'push_devices',
        'run_events',
        'run_knowledge',
        'run_messages',
        'runner_pairings',
        'runners',
        'runs',
        ...searchTables,
        'secrets',
        'sessions',
        'settings',
        'sync_boards',
        'sync_conflicts',
        'sync_items',
        'sync_links',
        'sync_outbox',
        'sync_runs',
        'sync_sources',
        'users',
        'work_intents',
        'work_operations',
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
    // Foreign-key refusal after allocating a number must leave both the project
    // and the next prepared lookup at the last committed version.
    expect(() => repos.cards.create({ ...values, column_id: 'missing' })).toThrow();
    expect(repos.projects.get(project.id)?.next_card_number).toBe(2);
    const second = repos.cards.create(values);
    expect(second.number).toBe(2);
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
