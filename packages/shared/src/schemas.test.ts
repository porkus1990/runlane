import { describe, expect, test } from 'vitest';
import * as f from './fixtures/entities.ts';
import { gmailManifestFixture } from './fixtures/manifest.ts';
import * as s from './index.ts';

const entities = {
  user: [s.userSchema, f.userFixture],
  session: [s.sessionSchema, f.sessionFixture],
  apiToken: [s.apiTokenSchema, f.apiTokenFixture],
  setting: [s.settingSchema, f.settingFixture],
  project: [s.projectSchema, f.projectFixture],
  projectRepo: [s.projectRepoSchema, f.projectRepoFixture],
  column: [s.columnSchema, f.columnFixture],
  card: [s.cardSchema, f.cardFixture],
  cardComment: [s.cardCommentSchema, f.cardCommentFixture],
  cardEvent: [s.cardEventSchema, f.cardEventFixture],
  attachment: [s.attachmentSchema, f.attachmentFixture],
  run: [s.runSchema, f.runFixture],
  runEvent: [s.runEventSchema, f.runEventFixture],
  approval: [s.approvalSchema, f.approvalFixture],
  job: [s.jobSchema, f.jobFixture],
  runner: [s.runnerSchema, f.runnerFixture],
  connection: [s.connectionSchema, f.connectionFixture],
  secret: [s.secretSchema, f.secretFixture],
  plugin: [s.pluginSchema, f.pluginFixture],
  auditLog: [s.auditLogSchema, f.auditLogFixture],
} as const;

describe('entities', () => {
  test.each(Object.entries(entities))('%s fixture is valid', (_name, [schema, fixture]) => {
    expect(schema.parse(fixture)).toEqual(fixture);
  });

  test('public variants drop secrets', () => {
    expect(s.publicUserSchema.parse(f.userFixture)).not.toHaveProperty('password_hash');
    expect(s.publicApiTokenSchema.parse(f.apiTokenFixture)).not.toHaveProperty('hash');
  });

  test('create schemas fill defaults, update schemas do not', () => {
    const created = s.cardCreateSchema.parse({ column_id: f.columnFixture.id, title: 'x' });
    expect(created).toMatchObject({ kind: 'code', priority: 'mittel', labels: [] });
    expect(s.cardUpdateSchema.parse({})).toEqual({});
    expect(s.columnUpdateSchema.parse({})).toEqual({});
    expect(s.projectUpdateSchema.parse({ name: 'n' })).toEqual({ name: 'n' });
  });

  test('schedule is either once or cron', () => {
    expect(s.scheduleSchema.safeParse({ at: '2026-12-15T08:00:00+01:00' }).success).toBe(true);
    expect(s.scheduleSchema.safeParse({ cron: '0 8 * * 1' }).success).toBe(false);
  });
});

describe('run state machine', () => {
  test('follows PLAN 5.6', () => {
    expect(s.canTransition('running', 'needs_input')).toBe(true);
    expect(s.canTransition('needs_input', 'running')).toBe(true);
    expect(s.canTransition('queued', 'succeeded')).toBe(false);
    expect(s.isFinalStatus('timed_out')).toBe(true);
  });
});

describe('runner protocol v1', () => {
  const runId = f.runFixture.id;

  test('accepts runner messages', () => {
    const messages = [
      {
        type: 'hello',
        protocol_version: 1,
        version: '0.1.0',
        capabilities: f.runnerFixture.capabilities,
        limits: f.runnerFixture.limits,
        running_runs: [],
      },
      { type: 'heartbeat', running_runs: [runId] },
      { type: 'claim' },
      {
        type: 'event',
        run_id: runId,
        seq: 1,
        event: { type: 'tool_call', payload: { call_id: 'c1', tool: 'Read', input: {} } },
      },
      { type: 'artifact', run_id: runId, name: 'diff', sha256: 'd'.repeat(64) },
      {
        type: 'finished',
        run_id: runId,
        status: 'succeeded',
        exit_reason: null,
        result: { summary: 'fertig' },
        usage: { cost_usd: 0.1 },
        session_ref: null,
      },
    ];
    for (const message of messages) expect(s.runnerToServerSchema.parse(message)).toEqual(message);
  });

  test('accepts server messages', () => {
    const messages = [
      { type: 'welcome', runner_id: f.runnerFixture.id },
      { type: 'error', code: 'runner.protocol', message: 'inkompatibel' },
      {
        type: 'assign',
        run: f.runFixture,
        card: f.cardFixture,
        project: f.projectFixture,
        repo: f.projectRepoFixture,
        prompt: 'p',
        mcp_config: null,
        secrets: {},
        limits: { max_runtime_min: 60, max_cost_usd: 5 },
      },
      { type: 'cancel', run_id: runId },
      { type: 'input', run_id: runId, text: 'ja' },
      {
        type: 'approval',
        run_id: runId,
        approval_id: f.approvalFixture.id,
        decision: 'approved',
        note: null,
      },
      { type: 'config', settings: {} },
    ];
    for (const message of messages) expect(s.serverToRunnerSchema.parse(message)).toEqual(message);
  });

  test('rejects other protocol versions', () => {
    expect(s.runnerToServerSchema.safeParse({ type: 'hello', protocol_version: 2 }).success).toBe(
      false,
    );
  });
});

describe('plugin manifest', () => {
  test('parses the example from the plan', () => {
    const manifest = s.pluginManifestSchema.parse(gmailManifestFixture);
    expect(s.toolEffect(manifest, 'gmail.search')).toBe('read');
    expect(s.toolEffect(manifest, 'gmail.delete')).toBe('external');
    expect(s.toolEffect(manifest, 'toString')).toBe('external');
  });

  test('requires an effect for every tool', () => {
    const broken = { ...gmailManifestFixture, tools: { 'gmail.send': {} } };
    expect(s.pluginManifestSchema.safeParse(broken).success).toBe(false);
  });
});

describe('import proposal', () => {
  test('requires a source for every card', () => {
    const card = {
      title: 't',
      body: '',
      kind: 'code',
      priority: 'hoch',
      labels: [],
      source: 'README.md',
      evidence: 'TODO',
    };
    const proposal = {
      summary: 's',
      stack: ['TypeScript'],
      test_command: null,
      setup_command: null,
      columns: s.DEFAULT_COLUMNS,
      cards: [card],
      rules: '',
      warnings: [],
    };
    expect(s.importProposalSchema.safeParse(proposal).success).toBe(true);
    const noSource = { ...proposal, cards: [{ ...card, source: '' }] };
    expect(s.importProposalSchema.safeParse(noSource).success).toBe(false);
  });
});
