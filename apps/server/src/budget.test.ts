/** HL-4: cost, token, turn and time limits stop runs that are already going. */
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import type { Card, Column, Run, RunUsage } from '@runlane/shared';
import { runnerHub } from './runners/hub.ts';
import { runService } from './runs/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
let columns: Column[];
let seq = 0;

beforeEach(async () => {
  box = createSandbox();
  app = await createTestApp({ RUNLANE_DATA: join(box.root, 'server') });
  await app.ready();
  cookies = await loginOwner(app);
  const created = await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  columns = created.columns;
  await api('POST', '/api/projects/demo/repos', {
    provider: 'local',
    name: 'demo',
    local_path: box.remote,
  });
  seq = 0;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  box.remove();
});

async function api(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, status = 0) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  if (status) expect(response.statusCode, response.body).toBe(status);
  else expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

const host = () =>
  app.ctx.repos.runners.create({
    name: 'weg',
    kind: 'remote',
    // A remote runner is only served with a valid runner token.
    token_id: app.ctx.repos.apiTokens.create({
      project_id: null,
      name: 'weg',
      hash: crypto.randomUUID(),
      scopes: ['runner'],
      expires_at: null,
    }).id,
    capabilities: {
      executors: ['fake', 'claude-code-terminal'],
      os: 'linux',
      tools: [],
      labels: [],
    },
    limits: { max_parallel: 4, resources: {} },
  });

async function card(agent_config: object = {}): Promise<Card> {
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: columns.find((c) => c.name === 'Bereit')!.id,
    title: 'Aufgabe',
    body: 'Tu was.',
    agent_config: { executor: 'fake', ...agent_config },
  });
  return card;
}

const runOf = (id: string): Run => app.ctx.repos.runs.listByCard(id).at(-1)!;
const project = () => app.ctx.repos.projects.findBySlug('demo')!;
const setDefaults = (defaults: object) =>
  app.ctx.repos.projects.update(project().id, { defaults: { ...project().defaults, ...defaults } });

/** Starts a run for a new card on a fake runner and reports `running`. */
async function running(agent_config: object = {}) {
  const service = runService(app.ctx);
  const runner = host();
  const c = await card(agent_config);
  service.enqueue(c.id, { actor: 'system' });
  const assignment = (await service.claim(runner))!;
  const send = (event: Parameters<typeof service.event>[1]['event']) =>
    service.event(runner.id, {
      type: 'event',
      run_id: assignment.run.id,
      seq: seq++,
      event,
    });
  await send({ type: 'status', payload: { status: 'running' } });
  const usage = (payload: RunUsage) => send({ type: 'usage', payload });
  return { service, runner, c, assignment, usage };
}

const cancelSpy = () => vi.spyOn(runnerHub(app.ctx), 'cancel');
const logs = (runId: string) =>
  app.ctx.repos.runEvents
    .listByRun(runId)
    .filter((event) => event.type === 'log')
    .map((event) => (event.payload as { message: string }).message);

describe('limits of one run', () => {
  test('the cost limit stops the run on the usage report, not before', async () => {
    const cancel = cancelSpy();
    const { c, usage } = await running({ max_cost_usd: 1 });
    await usage({ cost_usd: 0.9 });
    expect(runOf(c.id).status).toBe('running');
    expect(cancel).not.toHaveBeenCalled();
    await usage({ cost_usd: 1.2 });
    expect(runOf(c.id)).toMatchObject({ status: 'failed', exit_reason: 'budget_exceeded' });
    expect(cancel).toHaveBeenCalledWith(runOf(c.id).id);
    expect(logs(runOf(c.id).id).join()).toContain('Kostenlimit des Laufs');
    expect(app.ctx.repos.cardComments.listByCard(c.id).map((x) => x.body)).toContain(
      'Lauf 1 ist fehlgeschlagen: budget_exceeded',
    );
  });

  test('the token limit counts input and output tokens', async () => {
    const cancel = cancelSpy();
    const { c, usage } = await running({ max_tokens: 100 });
    await usage({ input_tokens: 60, output_tokens: 40 });
    expect(runOf(c.id).status).toBe('running');
    await usage({ input_tokens: 60, output_tokens: 41 });
    expect(runOf(c.id)).toMatchObject({ status: 'failed', exit_reason: 'tokens_exceeded' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  test('the turn limit of the project caps a higher card value', async () => {
    setDefaults({ max_turns: 3 });
    const { c, usage, assignment } = await running({ max_turns: 50 });
    expect(assignment.limits.max_turns).toBe(3);
    await usage({ turns: 3 });
    expect(runOf(c.id).status).toBe('running');
    await usage({ turns: 4 });
    expect(runOf(c.id)).toMatchObject({ status: 'failed', exit_reason: 'turns_exceeded' });
  });

  test('the instance cap applies when card and project name none', async () => {
    await api('PATCH', '/api/automation', { max_tokens_per_run: 10, max_turns_per_run: 2 });
    const { c, usage, assignment } = await running();
    expect(assignment.limits).toMatchObject({ max_tokens: 10, max_turns: 2 });
    await usage({ turns: 3 });
    expect(runOf(c.id).exit_reason).toBe('turns_exceeded');
  });

  test('a card cannot raise the cost cap of the project', async () => {
    setDefaults({ max_cost_usd: 2 });
    const { assignment, c, usage } = await running({ max_cost_usd: 10 });
    expect(assignment.limits.max_cost_usd).toBe(2);
    await usage({ cost_usd: 2.5 });
    expect(runOf(c.id).exit_reason).toBe('budget_exceeded');
  });

  test('without new settings everything behaves as before', async () => {
    const cancel = cancelSpy();
    const { assignment, c, usage } = await running();
    expect(assignment.limits).toEqual({
      max_runtime_min: 60,
      max_cost_usd: null,
      max_turns: null,
      max_tokens: null,
    });
    await usage({ cost_usd: 4.9, input_tokens: 9_000_000, output_tokens: 9_000_000, turns: 999 });
    expect(runOf(c.id).status).toBe('running');
    expect(cancel).not.toHaveBeenCalled();
    expect(await api('GET', '/api/automation')).toMatchObject({
      max_turns_per_run: null,
      max_tokens_per_run: null,
    });
  });
});

describe('budgets of the day and the project', () => {
  test('the daily budget also stops a run that is already going', async () => {
    const cancel = cancelSpy();
    await api('PATCH', '/api/automation', { daily_budget_usd: 1 });
    const { c, usage } = await running({ max_cost_usd: 4 });
    await usage({ cost_usd: 1 });
    expect(runOf(c.id).status).toBe('running');
    await usage({ cost_usd: 1.1 });
    expect(runOf(c.id)).toMatchObject({ status: 'failed', exit_reason: 'budget_exceeded' });
    expect(logs(runOf(c.id).id).join()).toContain('Tagesbudget überschritten');
    expect(cancel).toHaveBeenCalledOnce();
  });

  test('the project budget stops the run and holds the next one of the project', async () => {
    setDefaults({ daily_budget_usd: 0.5 });
    const { c, usage, service, runner } = await running({ max_cost_usd: 4 });
    await usage({ cost_usd: 0.4 });
    expect(runOf(c.id).status).toBe('running');
    await usage({ cost_usd: 0.6 });
    expect(runOf(c.id)).toMatchObject({ status: 'failed', exit_reason: 'budget_exceeded' });
    expect(logs(runOf(c.id).id).join()).toContain('Tagesbudget des Projekts');
    const next = await card();
    service.enqueue(next.id, { actor: 'system' });
    expect(await service.claim(runner)).toBeNull();
    setDefaults({ daily_budget_usd: undefined });
    expect(await service.claim(runner)).not.toBeNull();
  });

  test('the project budget of another project does not apply', async () => {
    setDefaults({ daily_budget_usd: 0.01 });
    const created = await api('POST', '/api/projects', { slug: 'other', name: 'Other' });
    await api('POST', '/api/projects/other/repos', {
      provider: 'local',
      name: 'other',
      local_path: box.remote,
    });
    const { card: other } = await api('POST', '/api/projects/other/cards', {
      column_id: (created.columns as Column[]).find((x) => x.role === 'todo')!.id,
      title: 'Aufgabe',
      body: 'Tu was.',
      agent_config: { executor: 'fake' },
    });
    const service = runService(app.ctx);
    const runner = host();
    service.enqueue(other.id, { actor: 'system' });
    const { run } = (await service.claim(runner))!;
    await service.event(runner.id, {
      type: 'event',
      run_id: run.id,
      seq: 0,
      event: { type: 'status', payload: { status: 'running' } },
    });
    await service.event(runner.id, {
      type: 'event',
      run_id: run.id,
      seq: 1,
      event: { type: 'usage', payload: { cost_usd: 3 } },
    });
    expect(app.ctx.repos.runs.get(run.id)!.status).toBe('running');
  });

  test('the project budget is a project setting that only the owner changes', async () => {
    const { project: updated } = await api('PATCH', '/api/projects/demo', {
      defaults: { daily_budget_usd: 12.5, max_turns: 30 },
    });
    expect(updated.defaults).toMatchObject({ daily_budget_usd: 12.5, max_turns: 30 });
    await api('PATCH', '/api/projects/demo', { defaults: { max_turns: 0 } }, 400);
    const anonymous = await app.inject({
      method: 'PATCH',
      url: '/api/projects/demo',
      payload: { defaults: { daily_budget_usd: 99 } },
    });
    expect(anonymous.statusCode).toBe(401);
  });
});

describe('hard time limit', () => {
  test('a run that outlives its time limit is ended and cancelled, whatever executor it uses', async () => {
    const cancel = cancelSpy();
    // The runner stays connected and keeps its lease: only the time limit can end the run.
    vi.spyOn(runnerHub(app.ctx), 'isConnected').mockReturnValue(true);
    const { c, service } = await running({ max_runtime_min: 5, executor: 'claude-code-terminal' });
    const started = Date.parse(runOf(c.id).started_at!);
    // Inside the limit plus the grace period nothing happens.
    service.sweep(started + 6 * 60_000);
    expect(runOf(c.id).status).toBe('running');
    expect(cancel).not.toHaveBeenCalled();
    service.sweep(started + 8 * 60_000);
    expect(runOf(c.id)).toMatchObject({ status: 'timed_out', exit_reason: 'timed_out' });
    expect(cancel).toHaveBeenCalledWith(runOf(c.id).id);
  });

  test('a run that waits for a person is not timed out', async () => {
    const { c, service } = await running({ max_runtime_min: 1 });
    const run = runOf(c.id);
    app.ctx.repos.runs.update(run.id, { status: 'needs_input' });
    // A parked run has no job any more.
    app.ctx.repos.jobs.delete(app.ctx.repos.jobs.findByRun(run.id)!.id);
    service.sweep(Date.parse(run.started_at!) + 60 * 60_000);
    expect(runOf(c.id).status).toBe('needs_input');
  });
});
