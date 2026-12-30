import { defaultAutomationPolicy } from '@runlane/shared/automation';
import { createHash } from 'node:crypto';
import { newId } from '@runlane/db';
import { READ_ONLY_CAPABILITY, STRICT_COST_FIXTURE } from '@runlane/runner-core';
import type { Column, PlanStep, Project } from '@runlane/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeProvider } from '@runlane/providers';
import { projectRepoFixture } from '@runlane/shared/fixtures/entities';
import { gitService } from '../git/service.ts';
import { listenAdapter } from '../automation/quality-socket.ts';
import { stepAccepted } from '../automation/steps.ts';
import { tick } from '../automation/service.ts';
import { SESSION_COOKIE } from '../auth/session.ts';
import { hashToken } from '../auth/tokens.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { RunService, runService } from '../runs/service.ts';

let app: FastifyInstance;
let owner: Record<string, string>;
let project: Project;
let column: Column;

beforeEach(async () => {
  app = await createTestApp();
  owner = await loginOwner(app);
  const local = await call('POST', '/api/projects', { slug: 'local', name: 'Local' });
  expect(local.statusCode).toBe(201);
  project = local.json().project;
  column = local.json().columns[0];
}, 30_000);
afterEach(() => app?.close(), 30_000);

function call(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  payload?: object,
  cookies = owner,
) {
  return app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
}

function member(role: 'viewer' | 'lead' | 'reviewer') {
  const { repos } = app.ctx;
  const user = repos.users.create({
    name: role,
    email: role + '@example.invalid',
    password_hash: 'unused',
    role: 'member',
  });
  const permission = repos.access.members.create({
    user_id: user.id,
    project_id: project.id,
    role,
  });
  const sessionToken = newId();
  repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken(sessionToken),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  return { cookies: { [SESSION_COOKIE]: sessionToken }, membership: permission.id };
}

test('D01 dispatches a diamond only after independent acceptance and reserves each assignment once', async () => {
  const { repos } = app.ctx;
  repos.projects.update(project.id, {
    defaults: { max_parallel_runs: 2, strict_budget: true, daily_budget_micros: 10_000 },
  });
  repos.settings.setValue('max_parallel', 2);
  const fixture = (tools: string[] = []) =>
    repos.runners.create({
      name: newId(),
      kind: 'embedded',
      status: 'online',
      limits: { max_parallel: 2, resources: {} },
      capabilities: {
        os: 'linux',
        executors: ['fake'],
        tools: [STRICT_COST_FIXTURE, READ_ONLY_CAPABILITY, ...tools],
        labels: [],
        execution: { revision: 1, isolation: 'none', no_shell: ['fake'] },
      },
    });
  const runner = fixture();
  const specialized = fixture(['design']);
  const reviewer = member('reviewer').cookies;
  const planStep = (key: string, role: PlanStep['role']): PlanStep => ({
    ...step(key, 1),
    role,
    phase: role === 'planner' ? 'planning' : 'testing',
    paths: [key + '.txt'],
    ...(key === 'C' ? { required_tools: ['design'] } : {}),
  });
  await price();
  const confirmed = await confirmKnowledge();
  const url = await draft({
    draft: {
      ...flow(),
      parallelism: 2,
      steps: [
        planStep('A', 'planner'),
        planStep('B', 'tester'),
        planStep('C', 'tester'),
        planStep('D', 'tester'),
      ],
      edges: [
        { predecessor: 'A', successor: 'B' },
        { predecessor: 'A', successor: 'C' },
        { predecessor: 'B', successor: 'D' },
        { predecessor: 'C', successor: 'D' },
      ],
    },
  });
  const decision = await approve(url);
  await call('PUT', '/api/projects/local/plan-start-policy', { enabled: true });
  expect(
    (await call('POST', url + '/start', { operation_id: newId(), ...decision })).statusCode,
  ).toBe(200);
  const cards = new Map<string, string>(
    (await call('GET', url))
      .json()
      .cards.map((card: { key: string; card_id: string }) => [card.key, card.card_id]),
  );
  const dispatch = (step: string, operation_id = newId(), runner_id = runner.id) =>
    call('POST', url + '/dispatch', { step, operation_id, revision: 1, runner_id });
  const accept = (step: string, run_id: string, cookies: Record<string, string> = reviewer) =>
    call(
      'POST',
      url + '/accept',
      { step, run_id, operation_id: newId(), revision: 1, handoff: handoff('v1') },
      cookies,
    );
  const code = (response: Awaited<ReturnType<typeof dispatch>>) => response.json().error.code;
  const service = runService(app.ctx);
  const complete = async (id: string, runnerId: string) => {
    await service.finished(runnerId, {
      type: 'finished',
      run_id: id,
      status: 'succeeded',
      exit_reason: null,
      session_ref: null,
      usage: { cost_usd: 0.00006 },
      result: { completed: true, summary: 'Fixture evidence' },
    });
  };
  expect(code(await call('POST', '/api/cards/' + cards.get('A') + '/runs'))).toBe(
    'planning.dispatch_pending',
  );
  expect(code(await dispatch('B'))).toBe('planning.dependencies');
  const id = newId();
  const [first, repeated] = await Promise.all([dispatch('A', id), dispatch('A', id)]);
  expect(first.statusCode, first.body).toBe(201);
  const a = first.json().run.id;
  expect(repeated.json().run.id).toBe(a);
  expect(code(await dispatch('A', id, specialized.id))).toBe('planning.stale');
  expect(code(await dispatch('A'))).toBe('runs.active');
  expect(repos.plans.attempts.list()).toHaveLength(1);
  expect(repos.costs.hold(a)).toMatchObject({ state: 'held', ceiling_micros: 60 });
  expect(await service.claim(specialized)).toBeNull();
  const pause = async (paused: boolean) => {
    expect(
      (await call('POST', url + '/pause', { operation_id: newId(), paused, revision: 1 }))
        .statusCode,
    ).toBe(200);
  };
  await pause(true);
  expect(await service.claim(runner)).toBeNull();
  await pause(false);
  const restartedDispatcher = new RunService(app.ctx);
  expect(await restartedDispatcher.claim(runner)).toMatchObject({
    execution_profile: 'no_shell',
    card: { kind: 'action' },
  });
  await complete(a, runner.id);
  expect((await accept('A', a, owner)).statusCode).toBe(403);
  expect(code(await dispatch('B'))).toBe('planning.dependencies');
  expect((await accept('A', a)).statusCode).toBe(200);
  expect(code(await dispatch('C'))).toBe('planning.runner_unavailable');
  const b = (await dispatch('B')).json().run.id;
  const c = (await dispatch('C', newId(), specialized.id)).json().run.id;
  expect(code(await dispatch('D'))).toBe('planning.dependencies');
  expect((await service.claim(runner))?.run.id).toBe(b);
  expect((await service.claim(specialized))?.run.id).toBe(c);
  await complete(b, runner.id);
  expect((await accept('B', b)).statusCode).toBe(200);
  expect(code(await dispatch('D'))).toBe('planning.dependencies');
  await complete(c, specialized.id);
  expect((await accept('C', c)).statusCode).toBe(200);
  const last = await dispatch('D');
  expect(last.statusCode).toBe(201);
  const d = last.json().run.id;
  expect(repos.plans.attempts.list()).toHaveLength(4);
  restartedDispatcher.sweep(Date.now() + 120_000);
  expect(repos.costs.hold(d)?.state).toBe('void');
  expect(restartedDispatcher.get(d).exit_reason).toBe('costs.reservation_expired');
  const lead = member('lead');
  const byLead = await call(
    'POST',
    url + '/dispatch',
    {
      step: 'D',
      operation_id: newId(),
      revision: 1,
      runner_id: runner.id,
    },
    lead.cookies,
  );
  expect(byLead.statusCode, byLead.body).toBe(201);
  repos.access.members.delete(lead.membership);
  expect(await restartedDispatcher.claim(runner)).toBeNull();
  expect(restartedDispatcher.get(byLead.json().run.id).exit_reason).toBe(
    'planning.assignment_revoked',
  );
  expect(
    (
      await call('POST', knowledge, {
        operation_id: newId(),
        action: 'archive',
        entry_id: confirmed.entry_id,
        base_version: confirmed.version,
      })
    ).statusCode,
  ).toBe(201);
  const history = await call('GET', '/api/cards/' + cards.get('A') + '/runs');
  expect(history.statusCode, history.body).toBe(200);
  expect(history.json()).toMatchObject({
    cost_error: 'knowledge_stale',
    runs: [{ id: a, status: 'succeeded' }],
  });
});

const units = { min: 1, max: 2 };
const step = (key: string, minutes: number): PlanStep => ({
  key,
  title: 'Step ' + key,
  description: 'Document one static fixture.',
  role: 'developer',
  executor: 'fake',
  model: 'fixture',
  phase: 'implementation',
  estimate: {
    minutes,
    attempts: 2,
    input_units: units,
    output_units: units,
    tool_units: { min: 0, max: 0 },
  },
  criteria: ['Fixture result is recorded.'],
  check_command: 'npm test',
  paths: ['fixture.txt'],
});
const flow = () => ({
  request: 'Document the local fixture.',
  steps: [step('A', 10), step('B', 10), step('C', 5)],
  edges: [
    { predecessor: 'A', successor: 'C' },
    { predecessor: 'B', successor: 'C' },
  ],
});
function handoff(version: string, path = 'result.txt') {
  const content = 'Reviewed fixture evidence ' + version;
  return {
    version: { type: 'source', source_version: version },
    changed_paths: [],
    criteria: [{ criterion: step('A', 1).criteria[0], evidence: 'Reviewed fixture output' }],
    tests: [{ command: 'npm test', exit_code: 0 }],
    artifacts: [{ path, content, sha256: createHash('sha256').update(content).digest('hex') }],
    questions: [],
    risks: [],
  };
}

test('D04 verifies evidence, delivers only current versions and stops affected successors', async () => {
  const { repos } = app.ctx;
  repos.projects.update(project.id, {
    defaults: { max_parallel_runs: 2, strict_budget: true, daily_budget_micros: 10_000 },
  });
  repos.settings.setValue('max_parallel', 2);
  const runner = repos.runners.create({
    name: 'D04 fixture',
    kind: 'embedded',
    status: 'online',
    limits: { max_parallel: 2, resources: {} },
    capabilities: {
      os: 'linux',
      executors: ['fake'],
      tools: [STRICT_COST_FIXTURE, READ_ONLY_CAPABILITY],
      labels: [],
      execution: { revision: 1, isolation: 'none', no_shell: ['fake'] },
    },
  });
  const reviewer = member('reviewer');
  const otherReviewer = member('lead');
  const viewer = member('viewer');
  await price();
  const url = await draft({
    draft: {
      request: 'Check the fixture.',
      steps: [
        { ...step('A', 1), role: 'planner', phase: 'planning', required_artifacts: ['result.txt'] },
        { ...step('B', 1), role: 'tester', phase: 'testing' },
      ],
      edges: [{ predecessor: 'A', successor: 'B' }],
    },
  });
  const decision = await approve(url);
  await call('PUT', '/api/projects/local/plan-start-policy', { enabled: true });
  expect(
    (await call('POST', url + '/start', { operation_id: newId(), ...decision })).statusCode,
  ).toBe(200);
  const dispatch = (step: string) =>
    call('POST', url + '/dispatch', {
      step,
      revision: 1,
      operation_id: newId(),
      runner_id: runner.id,
    });
  const queued = await dispatch('A');
  expect(queued.statusCode, queued.body).toBe(201);
  const a = queued.json().run.id;
  const service = runService(app.ctx);
  expect((await service.claim(runner))?.run.id).toBe(a);
  await service.finished(runner.id, {
    type: 'finished',
    run_id: a,
    status: 'succeeded',
    exit_reason: null,
    session_ref: null,
    usage: { cost_usd: 0.00006 },
    result: {
      completed: true,
      summary: 'Full conversation must not pass through',
      pr_url: 'https://example.invalid/pr/1',
    },
  });
  const release = {
    revision: 1,
    step: 'A',
    run_id: a,
    expected_handoff: 0,
    operation_id: newId(),
  };
  const accept = (body: object, listener = reviewer.cookies) =>
    call('POST', url + '/accept', body, listener);
  const invalid = await accept({ ...release, handoff: handoff('v1', 'different.txt') });
  expect(invalid.json().error.code).toBe('planning.handoff_evidence');
  const wrongHash = handoff('v1');
  wrongHash.artifacts[0]!.sha256 = '0'.repeat(64);
  expect((await accept({ ...release, handoff: wrongHash })).json().error.code).toBe(
    'planning.handoff_evidence',
  );
  expect(
    (await accept({ ...release, handoff: handoff('https://foreign.invalid/projects/x') })).json()
      .error.code,
  ).toBe('planning.handoff_link');
  expect((await accept({ ...release, handoff: handoff('v1') }, viewer.cookies)).statusCode).toBe(
    403,
  );
  expect((await dispatch('B')).json().error.code).toBe('planning.dependencies');
  const first = { ...release, handoff: handoff('v1') };
  expect((await accept(first)).json()).toMatchObject({ handoff_version: 1 });
  expect((await accept(first)).json()).toMatchObject({ handoff_version: 1 });
  expect((await accept({ ...first, handoff: handoff('changed') })).statusCode).toBe(409);
  const b1 = (await dispatch('B')).json().run.id;
  expect(repos.runs.get(b1)?.prompt).not.toContain('Reviewed fixture evidence');
  const assignment = await new RunService(app.ctx).claim(runner);
  expect(assignment?.run.id).toBe(b1);
  expect(assignment?.prompt).toContain('Reviewed fixture evidence v1');
  expect(assignment?.prompt).not.toContain('Full conversation must not pass through');
  expect(repos.plans.attemptForRun(b1)).toMatchObject({
    handoff_inputs: [{ version: 1 }],
    inputs_received_at: expect.any(String),
    inputs_used_at: expect.any(String),
  });
  const next = {
    ...release,
    expected_handoff: 1,
    operation_id: newId(),
    handoff: handoff('v2'),
  };
  expect((await accept(next, otherReviewer.cookies)).json()).toMatchObject({ handoff_version: 2 });
  expect(repos.runs.get(b1)?.status).toBe('cancelled');
  expect((await call('GET', url)).json().cards).toMatchObject([
    { key: 'A', status: 'accepted', published: true, handoff: { version: 2 } },
    { key: 'B', status: 'review_required' },
  ]);
  expect((await dispatch('B')).json().error.code).toBe('costs.unsettled');
  // The late receipt settles the stopped run and reveals an already-published result.
  await service.finished(runner.id, {
    type: 'finished',
    run_id: b1,
    status: 'succeeded',
    exit_reason: null,
    session_ref: null,
    usage: { cost_usd: 0.00006 },
    result: { completed: true, summary: 'Late receipt', pr_url: 'https://example.invalid/pr/2' },
  });
  expect(repos.runs.get(b1)?.status).toBe('cancelled');
  expect((await call('GET', url)).json().cards[1]).toMatchObject({
    status: 'review_required',
    published: true,
  });
  const second = await dispatch('B');
  expect(second.statusCode, second.body).toBe(201);
  const b2 = second.json().run.id;
  expect(repos.plans.attemptForRun(b2)).toMatchObject({ handoff_inputs: [{ version: 2 }] });
  repos.access.members.delete(otherReviewer.membership);
  expect(await service.claim(runner)).toBeNull();
  expect(repos.runs.get(b2)?.exit_reason).toBe('planning.handoff_required');
  expect(repos.plans.attemptForRun(b2)?.inputs_used_at).toBeNull();
  const withdraw = await call(
    'POST',
    url + '/revoke-handoff',
    { revision: 1, step: 'A', expected_handoff: 2, operation_id: newId() },
    reviewer.cookies,
  );
  expect(withdraw.statusCode, withdraw.body).toBe(200);
  expect((await call('GET', url)).json().cards[0]).toMatchObject({
    status: 'review_required',
    published: true,
    handoff: { version: 2, revoked: true },
  });
  expect((await call('GET', url)).json().cards[1].inputs_ready).toBe(false);
});
const requirements = (text: string) => ({
  title: 'Design contract',
  type: 'design',
  text,
  source: { type: 'import', reference: 'Design selection' },
  mandatory: true,
});
const knowledge = '/api/projects/local/knowledge';
const plans = '/api/projects/local/plans';

async function draft(extra = {}) {
  const response = await call('POST', plans, { operation_id: newId(), draft: flow(), ...extra });
  expect(response.statusCode, response.body).toBe(201);
  return '/api/plans/' + response.json().plan.id;
}
async function price(validFrom = '2020-01-01T00:00:00.000Z') {
  const response = await call('POST', '/api/automation/prices', {
    operation_id: newId(),
    provider: 'fake',
    model: 'fixture',
    valid_from: validFrom,
    valid_until: null,
    units_per_rate: 1,
    input_rate_micros: 10,
    output_rate_micros: 20,
    tool_rate_micros: 0,
    minimum_micros: 0,
    currency: 'USD',
    fx: null,
  });
  expect(response.statusCode, response.body).toBe(201);
}
async function confirmKnowledge(content = requirements('Match the approved template one-to-one.')) {
  const created = await call('POST', knowledge, {
    operation_id: newId(),
    action: 'create',
    content,
  });
  expect(created.statusCode, created.body).toBe(201);
  const { entry } = created.json();
  expect(entry.status).toBe('unverified');
  const confirmed = await call('POST', knowledge, {
    operation_id: newId(),
    action: 'confirm',
    entry_id: entry.entry_id,
    base_version: entry.version,
  });
  expect(confirmed.statusCode, confirmed.body).toBe(201);
  return confirmed.json().entry;
}
async function approve(url: string) {
  const initial = (await call('GET', url)).json();
  const decision = { revision: initial.revision.revision, digest: initial.preview.digest };
  const response = await call('POST', url + '/approve', { operation_id: newId(), ...decision });
  expect(response.statusCode, response.body).toBe(200);
  return decision;
}

test('C01 rejects invalid dependencies and cross-project cards without partial writes, preserves revisions, and serializes edits', async () => {
  const foreign = (
    await call('POST', '/api/projects', { slug: 'foreign', name: 'Foreign' })
  ).json();
  const card = app.ctx.repos.cards.create({
    project_id: foreign.project.id,
    column_id: foreign.columns[0].id,
    title: 'Foreign',
  });
  const draftWith = (predecessor: string, successor: string) => ({
    ...flow(),
    edges: [...flow().edges, { predecessor, successor }],
  });
  for (const [draft, status, extra] of [
    [draftWith('A', 'A'), 400, {}],
    [draftWith('C', 'A'), 400, {}],
    [draftWith('A', 'foreign-target'), 400, {}],
    [draftWith('A', 'C'), 400, {}],
    [{ ...flow(), steps: [step('A', 10), step('A', 5)] }, 400, {}],
    [flow(), 422, { source_card_id: card.id }],
  ] as const) {
    expect((await call('POST', plans, { operation_id: newId(), draft, ...extra })).statusCode).toBe(
      status,
    );
  }
  expect(app.ctx.repos.plans.list()).toEqual([]);
  expect(app.ctx.repos.plans.steps.list()).toEqual([]);
  expect(app.ctx.repos.plans.edges.list()).toEqual([]);
  const operation_id = newId();
  const initial = { operation_id, draft: draftWith('A', 'B') };
  const accepted = await call('POST', plans, initial);
  expect(accepted.statusCode, accepted.body).toBe(201);
  expect((await call('POST', plans, initial)).json().plan.id).toBe(accepted.json().plan.id);
  expect((await call('POST', plans, { operation_id, draft: flow() })).statusCode).toBe(409);
  const url = '/api/plans/' + accepted.json().plan.id;
  const edits = await Promise.all(
    ['first', 'second'].map((request) =>
      call('POST', url + '/revisions', {
        operation_id: newId(),
        base_revision: 1,
        draft: { ...flow(), request },
      }),
    ),
  );
  expect(edits.map((edit) => edit.statusCode).sort()).toEqual([201, 409]);
  expect((await call('GET', url + '?revision=1')).json().revision.draft.request).toBe(
    flow().request,
  );
  expect((await call('GET', url)).json().revision.revision).toBe(2);
});

test('C03/C04 display the source and critical path, bind approval to source and pricing, and create cards exactly once', async () => {
  const unknown = await draft();
  expect((await call('GET', unknown)).json().preview).toMatchObject({
    digest: null,
    estimate: { critical_minutes: 15, work_minutes: 25, max_micros: null },
  });
  await price();
  const source = app.ctx.repos.cards.create({
    project_id: project.id,
    column_id: column.id,
    title: 'Source request',
    body: 'Describe the fixture.',
    acceptance: 'Record the result.',
  });
  const url = await draft({ source_card_id: source.id });
  const initial = (await call('GET', url)).json();
  expect(initial.preview.source).toEqual({
    id: source.id,
    title: source.title,
    body: source.body,
    acceptance: source.acceptance,
  });
  const decision = await approve(url);
  const viewer = member('viewer');
  expect((await call('GET', url, undefined, viewer.cookies)).statusCode).toBe(200);
  for (const action of ['approve', 'start']) {
    expect(
      (
        await call(
          'POST',
          url + '/' + action,
          { operation_id: newId(), ...decision },
          viewer.cookies,
        )
      ).statusCode,
    ).toBe(403);
  }
  expect(
    (await call('POST', url + '/start', { operation_id: newId(), ...decision })).statusCode,
  ).toBe(422);
  expect(
    (await call('PUT', '/api/projects/local/plan-start-policy', { enabled: true })).statusCode,
  ).toBe(200);
  await price('2021-01-01T00:00:00.000Z');
  expect(
    (await call('POST', url + '/start', { operation_id: newId(), ...decision })).statusCode,
  ).toBe(409);
  const revised = await call('POST', url + '/revisions', {
    operation_id: newId(),
    base_revision: 1,
    draft: flow(),
  });
  expect(revised.statusCode, revised.body).toBe(201);
  expect(revised.json().revision.draft).toEqual(initial.revision.draft);
  expect(revised.json().revision.price_version).not.toEqual(initial.revision.price_version);
  const beforeSourceChange = await approve(url);
  const changedSource = await call('PATCH', '/api/cards/' + source.id, {
    acceptance: 'Record the result and explain the timeout.',
  });
  expect(changedSource.statusCode, changedSource.body).toBe(200);
  const refreshed = (await call('GET', url)).json().preview;
  expect(refreshed.source.acceptance).toBe('Record the result and explain the timeout.');
  expect(refreshed.digest).not.toBe(beforeSourceChange.digest);
  expect(
    (await call('POST', url + '/start', { operation_id: newId(), ...beforeSourceChange }))
      .statusCode,
  ).toBe(409);
  expect(app.ctx.repos.cards.listByProject(project.id).map((card) => card.id)).toEqual([source.id]);
  const next = await approve(url);
  const leader = member('lead');
  app.ctx.repos.access.members.delete(leader.membership);
  expect(
    (await call('POST', url + '/start', { operation_id: newId(), ...next }, leader.cookies))
      .statusCode,
  ).toBe(403);
  const results = await Promise.all(
    [0, 1].map(() => call('POST', url + '/start', { operation_id: newId(), ...next })),
  );
  expect(results.map((response) => response.statusCode)).toEqual([200, 200]);
  const cards = app.ctx.repos.cards
    .listByProject(project.id)
    .filter((card) => card.id !== source.id);
  expect(cards).toHaveLength(3);
  const last = cards.find((card) => card.title === 'Step C')!;
  expect(last.depends_on).toEqual(
    cards.filter((card) => card.id !== last.id).map((card) => card.id),
  );
  expect(app.ctx.repos.runs.list()).toEqual([]);
  expect(app.ctx.repos.jobs.list()).toEqual([]);
});

test('C08/C09 scope and version source knowledge, include confirmed rules across model changes, and reject stale grants', async () => {
  await price();
  const confirmed = await confirmKnowledge();
  const foreign = await call('POST', '/api/projects', { slug: 'foreign', name: 'Foreign' });
  expect(foreign.statusCode).toBe(201);
  const secret = await call('POST', '/api/projects/foreign/knowledge', {
    operation_id: newId(),
    action: 'create',
    content: { ...requirements('Other project text'), mandatory: false, visibility: 'leads' },
  });
  expect(secret.statusCode).toBe(201);
  expect((await call('GET', knowledge + '?q=Other')).json().entries).toEqual([]);
  const viewer = member('viewer');
  expect(
    (await call('GET', '/api/projects/foreign/knowledge', undefined, viewer.cookies)).statusCode,
  ).toBe(403);
  const url = await draft();
  const approved = await approve(url);
  const card = app.ctx.repos.cards.create({
    project_id: project.id,
    column_id: column.id,
    kind: 'research',
    title: 'Fixture',
    body: 'Document local execution.',
    agent_config: { executor: 'fake', model: 'fixture' },
  });
  const start = () => call('POST', '/api/cards/' + card.id + '/runs');
  const first = await start();
  expect(first.statusCode, first.body).toBe(201);
  const id = first.json().run.id;
  expect((await call('GET', '/api/runs/' + id)).json()).toMatchObject({
    knowledge: [{ entry_id: confirmed.entry_id, version: 2 }],
    run: { prompt: expect.stringContaining(confirmed.content.text) },
  });
  expect((await call('POST', '/api/runs/' + id + '/cancel')).statusCode).toBe(200);
  app.ctx.repos.cards.update(card.id, {
    agent_config: { executor: 'fake', model: 'second-model' },
  });
  const second = await start();
  expect(second.statusCode, second.body).toBe(201);
  expect((await call('GET', '/api/runs/' + second.json().run.id)).json().run.prompt).toContain(
    confirmed.content.text,
  );
  const archived = await call('POST', knowledge, {
    operation_id: newId(),
    action: 'archive',
    entry_id: confirmed.entry_id,
    base_version: 2,
  });
  expect(archived.statusCode).toBe(201);
  expect(
    (await call('GET', knowledge)).json().entries.map((entry: { status: string }) => entry.status),
  ).toEqual(['archived', 'confirmed', 'unverified']);
  expect((await call('GET', '/api/runs/' + id)).json()).toMatchObject({
    context_stale: true,
    run: { prompt: '' },
  });
  expect(
    (await call('POST', url + '/start', { operation_id: newId(), ...approved })).statusCode,
  ).toBe(409);
});

test('C02 validates a completed seven-area planning result without starting any work', async () => {
  const card = app.ctx.repos.cards.create({
    project_id: project.id,
    column_id: column.id,
    kind: 'research',
    title: 'User management design',
  });
  const areas = [
    'Data model',
    'Registration',
    'Sign-in',
    'Password reset',
    'Second factor',
    'Security tests',
    'Documentation',
  ];
  const steps = areas.map((title, index) => ({ ...step('S' + index, 10), title }));
  const edges = [
    [0, 1],
    [1, 2],
    [1, 3],
    [2, 4],
    [3, 5],
    [4, 5],
    [5, 6],
  ].map(([before, after]) => ({ predecessor: 'S' + before, successor: 'S' + after }));
  const requirements = areas.map((requirement, index) => ({
    requirement,
    steps: ['S' + index],
    question: null,
  }));
  const structured = { request: 'Design user management.', steps, edges, requirements };
  const run = app.ctx.repos.runs.create({
    card_id: card.id,
    attempt: 1,
    prompt: 'Plan only',
    executor: 'fake',
    status: 'succeeded',
    result: { completed: true, summary: JSON.stringify(structured) },
  });
  const path = '/api/projects/local/plan-output';
  const body = { run_id: run.id, requirements: areas };
  const ok = await call('POST', path, body);
  expect(ok.statusCode, ok.body).toBe(200);
  expect(ok.json().draft.requirements).toEqual(requirements);
  for (const invalid of [
    { ...structured, tools: ['unknown.tool'] },
    { ...structured, steps: Array.from({ length: 101 }, (_, index) => step('N' + index, 1)) },
    { ...structured, requirements: requirements.slice(1) },
  ]) {
    app.ctx.repos.runs.update(run.id, {
      result: { completed: true, summary: JSON.stringify(invalid) },
    });
    expect((await call('POST', path, body)).statusCode).toBe(422);
  }
  expect(app.ctx.repos.runs.list()).toHaveLength(1);
  expect(app.ctx.repos.plans.list()).toHaveLength(0);
  expect(app.ctx.repos.jobs.list()).toHaveLength(0);
});

test('D05 dispatches to a real runner with a soft cost limit; strict mode stays closed', async () => {
  const { repos } = app.ctx;
  const runner = repos.runners.create({
    name: 'real',
    kind: 'embedded',
    status: 'online',
    limits: { max_parallel: 2, resources: {} },
    capabilities: {
      os: 'linux',
      executors: ['fake'],
      tools: [],
      labels: [],
      execution: { revision: 1, isolation: 'none', no_shell: [] },
    },
  });
  await price();
  const url = await draft({
    draft: { ...flow(), parallelism: 1, steps: [step('A', 1)], edges: [] },
  });
  const decision = await approve(url);
  await call('PUT', '/api/projects/local/plan-start-policy', { enabled: true });
  await call('POST', url + '/start', { operation_id: newId(), ...decision });
  const dispatch = () =>
    call('POST', url + '/dispatch', {
      step: 'A',
      operation_id: newId(),
      revision: 1,
      runner_id: runner.id,
    });
  repos.projects.update(project.id, {
    defaults: { strict_budget: true, daily_budget_micros: 10_000 },
  });
  // The approval digest covers the project defaults.
  expect((await dispatch()).json().error.code).toBe('planning.stale');
  repos.projects.update(project.id, { defaults: {} });
  const response = await dispatch();
  expect(response.statusCode, response.body).toBe(201);
  const id = response.json().run.id;
  expect(repos.costs.hold(id)).toBeUndefined();
  const service = runService(app.ctx);
  service.sweep();
  const assignment = await service.claim(runner);
  expect(assignment?.run.id).toBe(id);
  expect(assignment?.limits.max_cost_usd).toBeCloseTo(0.00006);
  expect(assignment?.limits.strict_cost_micros).toBeUndefined();
  const cardId = assignment!.card.id;
  expect(
    repos.cardComments
      .listByCard(cardId)
      .map((c) => c.body)
      .join(' '),
  ).toContain('nicht garantiert');
});
test('an order on the exact revision serializes writers and does not adopt other plans', async () => {
  const { repos } = app.ctx;
  repos.projects.update(project.id, { defaults: { max_parallel_runs: 3 } });
  repos.settings.setValue('max_parallel', 3);
  repos.runners.create({
    name: newId(),
    kind: 'embedded',
    status: 'online',
    limits: { max_parallel: 3, resources: {} },
    capabilities: {
      os: 'linux',
      executors: ['fake'],
      labels: [],
      tools: [READ_ONLY_CAPABILITY, STRICT_COST_FIXTURE],
      execution: { revision: 1, isolation: 'none', no_shell: ['fake'] },
    },
  });
  await price();
  const url = await draft({
    draft: {
      ...flow(),
      parallelism: 2,
      steps: ['A', 'B', 'C'].map((key) => ({
        ...step(key, 1),
        role: 'planner',
        phase: 'planning',
      })),
    },
  });
  const decision = await approve(url);
  await call('PUT', '/api/projects/local/plan-start-policy', { enabled: true });
  const started = await call('POST', url + '/start', { operation_id: newId(), ...decision });
  expect(started.statusCode, started.body).toBe(200);
  expect(repos.runs.list()).toHaveLength(0);
  const configured = await call('PUT', '/api/projects/local/automation', {
    ...defaultAutomationPolicy,
    mode: 'pr',
    pickup: false,
    budget_usd: 1,
  });
  expect(configured.statusCode, configured.body).toBe(200);
  const input = { operation_id: newId(), revision: 1, policy_version: 1 };
  expect((await call('POST', url + '/automation', { ...input, revision: 2 })).statusCode).toBe(409);
  expect(repos.runs.list()).toHaveLength(0);
  for (let i = 0; i < 2; i++) {
    const response = await call('POST', url + '/automation', input);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().count).toBe(3);
  }
  const states = repos.automation.inProject(project.id).map((m) => m.intent.reason);
  expect(repos.runs.list(), states.join(',')).toHaveLength(1);
  expect(states).toContain('dependency');
});
test.each(['digest', 'ci'] as const)(
  'RA23 %s handoff is tied to the approved plan, artifact and revision',
  async (method) => {
    const { ctx } = app,
      { repos } = ctx;
    const dir = await mkdtemp(join(tmpdir(), 'ra23-'));
    let close: (() => Promise<void>) | undefined;
    try {
      repos.projects.update(project.id, {
        defaults: { max_parallel_runs: 2, strict_budget: true, daily_budget_micros: 10_000_000 },
      });
      repos.settings.setValue('max_parallel', 2);
      const runner = repos.runners.create({
        name: newId(),
        kind: 'embedded',
        status: 'online',
        limits: { max_parallel: 2, resources: {} },
        capabilities: {
          os: 'linux',
          executors: ['fake'],
          labels: [],
          tools: [READ_ONLY_CAPABILITY, STRICT_COST_FIXTURE],
          execution: { revision: 1, isolation: 'none', no_shell: ['fake'] },
        },
      });
      const content = 'A fixed, approved result';
      const sha = createHash('sha256').update(content).digest('hex');
      const ci = method === 'ci';
      const code = { ...step('A', 1), criteria: ['[ci:build]'] };
      const planning: PlanStep = {
        ...step('A', 1),
        role: 'planner',
        phase: 'planning',
        criteria: ['[sha256:' + sha + ']'],
        required_artifacts: ['result.txt'],
        check_command: 'runlane:sha256',
      };
      const head = 'f'.repeat(40),
        baseSha = '9'.repeat(40),
        merged = '5'.repeat(40);
      const hosted = 'https://github.com/test/demo/pull/1';
      const provider = createFakeProvider();
      const git = gitService(ctx);
      const repoId = newId();
      let writes = 0;
      if (ci) {
        const connection = (
          await call('POST', '/api/connections', {
            type: 'github',
            name: 'Demo',
            secret: 'github_pat_for_local_test_only',
          })
        ).json().connection;
        const repo = repos.projectRepos.create({
          ...projectRepoFixture,
          project_id: project.id,
          id: repoId,
          provider: 'github',
          owner: 'test',
          name: 'demo',
          default_branch: 'main',
          connection_id: connection.id,
        });
        await provider.openPullRequest(repo, {
          head: 'runlane/demo',
          base: 'main',
          title: 'test',
          body: '',
        });
        Object.assign(provider.pulls[0]!, { url: hosted, head_sha: head });
        provider.setChecks(head, [{ name: 'build', url: null, state: 'success' }]);
        provider.pullProof = async (ref, n) => ({
          pull: await provider.getPullRequest(ref, n),
          baseSha,
          paths: ['fixture.txt'],
          checks: ['build'],
          protectedMerge: false,
          mergedSha: provider.pulls[0]!.state === 'merged' ? merged : null,
        });
        git.setProviderFactory(() => provider);
        ctx.config.protectedMergeDir = dir;
        close = await listenAdapter(
          dir,
          ctx.config.dataDir,
          repo.id + '.sock',
          async (path, value) => {
            if (path === '/v1/check')
              return {
                target: value,
                ticket: 'local-planning-approval-123',
                protected: true,
                authorized: true,
                atomic: true,
              };
            const { target } = value as { target: { head: string; base: string; branch: string } };
            if (
              path !== '/v1/merge' ||
              target.head !== head ||
              target.base !== baseSha ||
              target.branch !== 'main' ||
              provider.pulls[0]!.state !== 'open'
            )
              throw Error('rejected');
            writes++;
            provider.merge(1);
            return { merged };
          },
        );
      }
      await price();
      const url = await draft({
        draft: { ...flow(), parallelism: 1, steps: [ci ? code : planning], edges: [] },
      });
      const decision = await approve(url);
      await call('PUT', '/api/projects/local/plan-start-policy', { enabled: true });
      const started = await call('POST', url + '/start', { operation_id: newId(), ...decision });
      expect(started.statusCode, started.body).toBe(200);
      const configured = await call('PUT', '/api/projects/local/automation', {
        ...defaultAutomationPolicy,
        mode: 'auto',
        goal: 'merge',
        budget_usd: 10,
        repo_id: ci ? repoId : null,
        paths: ['fixture.txt'],
        handoff_ci: ci,
        handoff_digest: !ci,
      });
      expect(configured.statusCode, configured.body).toBe(200);
      const order = await call('POST', url + '/automation', {
        operation_id: newId(),
        revision: 1,
        policy_version: 1,
      });
      expect(order.statusCode, order.body).toBe(200);
      const service = runService(ctx);
      const first = (await service.claim(runner))!.run;
      const complete = async (run_id: string, result: { summary: string }) =>
        service.finished(runner.id, {
          type: 'finished',
          run_id,
          status: 'succeeded',
          exit_reason: null,
          session_ref: null,
          usage: { cost_usd: 0.00006 },
          result,
        });
      const card = () => repos.cards.get(first.card_id)!;
      const current = () => repos.automation.byCard(first.card_id)!;
      const check = () => {
        repos.automation.update(current().id, { due: '2000' });
        tick(ctx);
      };
      const result = {
        summary: content,
        completed: true,
        ...(ci
          ? {
              revision: head,
              pr_url: hosted,
              tests: { passed: true, command: 'npm test' },
              criteria: [{ index: 1, status: 'met' as const }],
            }
          : {}),
      };
      await complete(first.id, result);
      if (ci) {
        const review = (await service.claim(runner))?.run;
        expect(
          review,
          JSON.stringify({
            order: current().intent,
            runs: repos.runs.list().map((r) => [r.status, r.exit_reason]),
            comments: repos.cardComments.listByCard(first.card_id).map((c) => c.code),
          }),
        ).toBeDefined();
        service.report(review!.id, { summary: 'Checked', findings: [] });
        await complete(review!.id, { summary: 'Checked' });
        await git.sync();
        check();
        await vi.waitFor(
          () => expect(card().pr?.state, JSON.stringify(current().intent)).toBe('merged'),
          { timeout: 5000 },
        );
      }
      check();
      check();
      expect(current().intent.state, JSON.stringify(current().intent)).toBe('done');
      expect(writes).toBe(ci ? 1 : 0);
      expect(stepAccepted(ctx, card(), first.id)).toBe(true);
      const item = repos.plans.stepForCard(first.card_id)!;
      const evidence = repos.plans.latestHandoff(item.id)!;
      expect(evidence).toMatchObject({ released_by: 'system', version: 1 });
      if (ci)
        expect(evidence.evidence.version).toMatchObject({
          type: 'commit',
          head_sha: head,
          base_sha: baseSha,
        });
      else
        expect(evidence.evidence.artifacts[0]).toMatchObject({
          path: 'result.txt',
          sha256: sha,
          content,
        });
      const recorded = repos.runs.get(first.id)!.result!;
      repos.runs.update(first.id, {
        result: {
          ...recorded,
          ...(ci ? { revision: 'd'.repeat(40) } : { summary: 'Unexpected content' }),
        },
      });
      expect(stepAccepted(ctx, card(), first.id)).toBe(false);
    } finally {
      await close?.();
      await rm(dir, { recursive: true, force: true });
    }
  },
  45_000,
);
