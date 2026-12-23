/** One-time worker tokens (HW-1): issuing, binding, use-up, expiry and the second connection. */
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  connectWebSocket,
  createFakeExecutor,
  RunnerAgent,
  type FakeScript,
  type RunnerOptions,
} from '@runlane/runner-core';
import { createSandbox, testCard, testProject, testRepo } from '@runlane/runner-core/testing/git';
import type { Sandbox } from '@runlane/runner-core/testing/git';
import { runFixture } from '@runlane/shared/fixtures/entities';
import { hashToken, randomToken } from './auth/tokens.ts';
import type { Assignment } from './runners/dispatcher.ts';
import { runnerHub, type RunnerHub } from './runners/hub.ts';
import { MemoryDispatcher } from './runners/memory-dispatcher.ts';
import { issueWorkerToken, workerRunId, workerTokenTtlMinutes } from './runners/worker-token.ts';
import { runService } from './runs/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;

beforeEach(async () => {
  box = createSandbox();
  app = await createTestApp({ RUNLANE_DATA: join(box.root, 'server') });
  await app.ready();
  cookies = await loginOwner(app);
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  box.remove();
});

const post = (url: string, payload: object, as?: string) =>
  app.inject({
    method: 'POST',
    url,
    payload,
    ...(as ? { headers: { authorization: `Bearer ${as}` } } : { cookies }),
  });

async function project(slug: string, withRepo = true) {
  const created = (await post('/api/projects', { slug, name: slug })).json();
  if (withRepo) {
    await post(`/api/projects/${slug}/repos`, {
      provider: 'local',
      name: slug,
      local_path: box.remote,
    });
  }
  return { id: created.project.id as string, slug, column: created.columns[0].id as string };
}

async function queuedRun(p: { slug: string; column: string }, config: object = {}) {
  const { card } = (
    await post(`/api/projects/${p.slug}/cards`, {
      column_id: p.column,
      kind: 'research',
      title: 'Aufgabe',
      body: 'x',
      agent_config: { executor: 'fake', approval_level: 'none', ...config },
    })
  ).json();
  return runService(app.ctx).enqueue(card.id, { actor: 'system' });
}

function projectToken(projectId: string, scopes: ('api:read' | 'api:write')[]) {
  const secret = randomToken('wb_');
  app.ctx.repos.apiTokens.create({
    name: 'ci',
    hash: hashToken(secret),
    scopes,
    project_id: projectId,
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  return secret;
}

describe('issuing', () => {
  test('the owner gets a run-bound token that is stored as a hash and expires soon', async () => {
    const p = await project('demo');
    const run = await queuedRun(p, { max_runtime_min: 10 });
    const start = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: start });
    const response = await post('/api/runners/worker-tokens', { run_id: run.id });
    expect(response.statusCode).toBe(201);
    const { token, secret } = response.json();
    expect(secret).toMatch(/^rlw_/);
    expect(token).toMatchObject({ project_id: p.id, scopes: ['runner', 'worker'] });
    expect(token).not.toHaveProperty('hash');
    // The lifetime is capped by the run's runtime plus a buffer: 10 + 5 minutes, not 30.
    expect(token.expires_at).toBe(new Date(start + 15 * 60_000).toISOString());
    const row = app.ctx.repos.apiTokens.findByHash(hashToken(secret))!;
    expect(workerRunId(row)).toBe(run.id);
    expect(JSON.stringify(app.ctx.repos.auditLog.list())).not.toContain(secret);
  });

  test('a project token gets the standard lifetime of 30 minutes', async () => {
    const p = await project('demo');
    const start = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: start });
    const response = await post('/api/runners/worker-tokens', { project_id: p.id });
    expect(response.statusCode).toBe(201);
    expect(response.json().token.expires_at).toBe(new Date(start + 30 * 60_000).toISOString());
  });

  test('the lifetime follows RUNLANE_WORKER_TOKEN_TTL_MINUTES within 5 to 240', async () => {
    expect(workerTokenTtlMinutes(240, null)).toBe(240);
    expect(workerTokenTtlMinutes(5, 600)).toBe(5);
    await expect(createTestApp({ RUNLANE_WORKER_TOKEN_TTL_MINUTES: '4' })).rejects.toThrow();
    await expect(createTestApp({ RUNLANE_WORKER_TOKEN_TTL_MINUTES: '241' })).rejects.toThrow();
    const short = await createTestApp({ RUNLANE_WORKER_TOKEN_TTL_MINUTES: '5' });
    expect(short.ctx.config.workerTokenTtlMinutes).toBe(5);
    await short.close();
  });

  test('without login and without write access nothing is issued', async () => {
    const p = await project('demo');
    const anonymous = await app.inject({
      method: 'POST',
      url: '/api/runners/worker-tokens',
      payload: { project_id: p.id },
    });
    expect(anonymous.statusCode).toBe(401);
    const read = await post(
      '/api/runners/worker-tokens',
      { project_id: p.id },
      projectToken(p.id, ['api:read']),
    );
    expect(read.statusCode).toBe(403);
    const runnerOnly = randomToken('wb_');
    app.ctx.repos.apiTokens.create({
      name: 'r',
      hash: hashToken(runnerOnly),
      scopes: ['runner'],
      project_id: p.id,
      expires_at: null,
    });
    expect(
      (await post('/api/runners/worker-tokens', { project_id: p.id }, runnerOnly)).statusCode,
    ).toBe(403);
    expect(app.ctx.repos.apiTokens.list().filter((t) => t.scopes.includes('worker'))).toEqual([]);
  });

  test('a project token with write access reaches only its own project', async () => {
    const own = await project('own');
    const foreign = await project('foreign');
    const secret = projectToken(own.id, ['api:write']);
    const ownRun = await queuedRun(own);
    const foreignRun = await queuedRun(foreign);
    expect(
      (await post('/api/runners/worker-tokens', { run_id: ownRun.id }, secret)).statusCode,
    ).toBe(201);
    expect(
      (await post('/api/runners/worker-tokens', { run_id: foreignRun.id }, secret)).statusCode,
    ).toBe(403);
    expect(
      (await post('/api/runners/worker-tokens', { project_id: foreign.id }, secret)).statusCode,
    ).toBe(403);
  });

  test('needs a queued run of the named project, and the worker scope cannot be created by hand', async () => {
    const p = await project('demo');
    const other = await project('other');
    const run = await queuedRun(p);
    expect((await post('/api/runners/worker-tokens', {})).statusCode).toBe(400);
    expect(
      (await post('/api/runners/worker-tokens', { run_id: '01JF0000000000000000000000' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await post('/api/runners/worker-tokens', { run_id: run.id, project_id: other.id }))
        .statusCode,
    ).toBe(404);
    app.ctx.repos.runs.update(run.id, { status: 'running' });
    const busy = await post('/api/runners/worker-tokens', { run_id: run.id });
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error.code).toBe('runners.worker_run_not_queued');
    const manual = await post('/api/api-tokens', {
      name: 'w',
      scopes: ['runner', 'worker'],
      project_id: p.id,
    });
    expect(manual.statusCode).toBe(400);
    expect(manual.json().error.code).toBe('runners.token_worker_scope');
  });
});

describe('assignment', () => {
  const host = (tokenId: string, labels: string[]) =>
    app.ctx.repos.runners.create({
      name: `host-${tokenId}-${labels.length}`,
      kind: 'remote',
      token_id: tokenId,
      capabilities: { executors: ['fake'], os: 'linux', tools: [], labels },
      limits: { max_parallel: 1, resources: {} },
    });

  test('a worker gets only the run it was issued for, not an earlier one', async () => {
    const p = await project('demo');
    const first = await queuedRun(p);
    const second = await queuedRun(p);
    const { token } = issueWorkerToken(app.ctx, {
      projectId: p.id,
      runId: second.id,
      maxRuntimeMin: 5,
    });
    const claimed = await runService(app.ctx).claim(host(token.id, ['worker']));
    expect(claimed?.run.id).toBe(second.id);
    expect(app.ctx.repos.runs.get(first.id)?.status).toBe('queued');
  });

  test('a worker bound to a run that is gone gets nothing', async () => {
    const p = await project('demo');
    await queuedRun(p);
    const { token } = issueWorkerToken(app.ctx, {
      projectId: p.id,
      runId: '01JF0000000000000000000000',
      maxRuntimeMin: 5,
    });
    expect(await runService(app.ctx).claim(host(token.id, ['worker']))).toBeNull();
  });

  test('a project worker token does not get work of another project', async () => {
    const other = await project('other');
    const mine = await project('mine');
    const foreignRun = await queuedRun(other);
    const ownRun = await queuedRun(mine);
    const { token } = issueWorkerToken(app.ctx, {
      projectId: mine.id,
      runId: null,
      maxRuntimeMin: null,
    });
    const claimed = await runService(app.ctx).claim(host(token.id, ['worker']));
    expect(claimed?.run.id).toBe(ownRun.id);
    expect(app.ctx.repos.runs.get(foreignRun.id)?.status).toBe('queued');
  });

  test('a global runner token gets no work as a worker, but still as a permanent runner', async () => {
    const p = await project('demo');
    const run = await queuedRun(p);
    const global = app.ctx.repos.apiTokens.create({
      name: 'old',
      hash: hashToken('wb_old'),
      scopes: ['runner'],
      expires_at: null,
    });
    expect(await runService(app.ctx).claim(host(global.id, ['worker']))).toBeNull();
    const permanent = await runService(app.ctx).claim(host(global.id, []));
    expect(permanent?.run.id).toBe(run.id);
  });
});

describe('connection', () => {
  let hub: RunnerHub;
  let dispatcher: MemoryDispatcher;
  let agents: RunnerAgent[];
  let url: string;
  let projectId: string;
  const quick: Partial<RunnerOptions> = { heartbeatMs: 30, reconnectMinMs: 10, cancelGraceMs: 500 };
  let n = 0;

  beforeEach(async () => {
    agents = [];
    dispatcher = new MemoryDispatcher();
    hub = runnerHub(app.ctx);
    hub.setDispatcher(dispatcher);
    await app.listen({ port: 0, host: '127.0.0.1' });
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    projectId = (await project('conn', false)).id;
  });
  afterEach(async () => {
    await Promise.all(agents.map((agent) => agent.stop()));
  });

  const until = (check: () => unknown) =>
    expect.poll(check, { timeout: 10_000, interval: 20 }).toBeTruthy();

  function assignment(script: FakeScript): Assignment {
    const id = `01JF000000000000000002${String(++n).padStart(4, '0')}`;
    return {
      run: { ...runFixture, id, executor: 'fake', attempt: n },
      card: { ...testCard, number: n },
      project: testProject,
      repo: testRepo(box.remote),
      prompt: `Tu was.\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
      mcp_config: null,
      secrets: {},
      limits: { max_runtime_min: 1, max_cost_usd: 5 },
    };
  }

  function agent(secret: string, options: Partial<RunnerOptions> = {}) {
    const fatal: string[] = [];
    const logs: string[] = [];
    const a = new RunnerAgent({
      connect: () => connectWebSocket(url, secret),
      executors: [createFakeExecutor()],
      dataDir: join(box.root, 'runner-' + agents.length),
      limits: { max_parallel: 1, resources: {} },
      onFatal: (message) => fatal.push(message),
      log: (_level, message) => logs.push(message),
      ...quick,
      ...options,
    });
    agents.push(a);
    return { agent: a, fatal, logs };
  }

  const issue = () => issueWorkerToken(app.ctx, { projectId, runId: null, maxRuntimeMin: null });
  const enqueue = (script: FakeScript) => {
    const run = dispatcher.enqueue(assignment(script));
    hub.wake();
    return run;
  };

  test('a worker token is used up with the first finished run', async () => {
    const { token, secret } = issue();
    const { agent: worker } = agent(secret, { labels: ['worker'] });
    await worker.start();
    const run = enqueue({ steps: [{ message: 'fertig' }] });
    await until(() => run.status === 'succeeded');
    await until(
      () => app.ctx.repos.apiTokens.get(token.id)!.expires_at! <= new Date().toISOString(),
    );
    // The token is not accepted again.
    await expect(connectWebSocket(url, secret)).rejects.toThrow('Token');
    expect(
      app.ctx.repos.auditLog.list().some((e) => e.action === 'runner.worker_token_consumed'),
    ).toBe(true);
  });

  test('an expired token is refused at the connection', async () => {
    const { token, secret } = issue();
    app.ctx.repos.apiTokens.update(token.id, {
      expires_at: new Date(Date.now() - 1000).toISOString(),
    });
    await expect(connectWebSocket(url, secret)).rejects.toThrow('Token');
  });

  test('a token that runs out in the middle of a run does not lose the run', async () => {
    const { token, secret } = issue();
    const { agent: worker, fatal } = agent(secret, { labels: ['worker'] });
    await worker.start();
    // The expiry is set after the connection stands, so a slow machine cannot refuse the connection itself.
    app.ctx.repos.apiTokens.update(token.id, {
      expires_at: new Date(Date.now() + 700).toISOString(),
    });
    const run = enqueue({ steps: [{ message: 'a' }, { sleep_ms: 1500 }, { message: 'b' }] });
    await until(() => run.status === 'running');
    await until(
      () => app.ctx.repos.apiTokens.get(token.id)!.expires_at! <= new Date().toISOString(),
    );
    await until(() => run.status === 'succeeded');
    expect(run.exitReason).not.toBe('runner_lost');
    expect(dispatcher.messages(run.assignment.run.id)).toEqual(['a', 'b']);
    // Once the run is finished the worker token is used up, so a later reconnect is refused by design (HW-1):
    // that refusal is the only fatal message the runner may see, and it may arrive after the run ended.
    expect(fatal.filter((message) => !message.includes('lehnt das Token ab'))).toEqual([]);
  });

  test('a global runner token is refused for worker operation', async () => {
    const secret = randomToken('wb_');
    app.ctx.repos.apiTokens.create({
      name: 'old',
      hash: hashToken(secret),
      scopes: ['runner'],
      expires_at: null,
    });
    const { agent: worker, fatal } = agent(secret, { labels: ['worker'] });
    await worker.start();
    await until(() => fatal.length > 0);
    expect(fatal[0]).toContain('Einmal-Token');
    expect(app.ctx.repos.runners.list()).toEqual([]);
  });

  test('a worker token without a project binding is refused', async () => {
    const secret = randomToken('wb_');
    app.ctx.repos.apiTokens.create({
      name: 'worker',
      hash: hashToken(secret),
      scopes: ['runner', 'worker'],
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    const { agent: worker, fatal } = agent(secret, { labels: ['worker'] });
    await worker.start();
    await until(() => fatal.length > 0);
  });

  test('an existing permanent runner with a global token keeps working', async () => {
    const secret = randomToken('wb_');
    app.ctx.repos.apiTokens.create({
      name: 'old',
      hash: hashToken(secret),
      scopes: ['runner'],
      expires_at: null,
    });
    const { agent: old, fatal } = agent(secret);
    await old.start();
    const run = enqueue({ steps: [{ message: 'ok' }] });
    await until(() => run.status === 'succeeded');
    expect(fatal).toEqual([]);
  });

  test('the second connection with the same token is refused, the first stays', async () => {
    const { secret } = issue();
    const first = agent(secret);
    await first.agent.start();
    await until(() => app.ctx.repos.runners.list()[0]?.status === 'online');
    const runnerId = app.ctx.repos.runners.list()[0]!.id;
    const second = agent(secret, { reconnectMinMs: 5_000 });
    await second.agent.start();
    await until(() => second.logs.some((line) => line.includes('schon ein Runner verbunden')));
    expect(first.fatal).toEqual([]);
    expect(second.fatal).toEqual([]);
    expect(hub.isConnected(runnerId)).toBe(true);
    // The first connection still gets its work.
    const run = enqueue({ steps: [{ message: 'noch da' }] });
    await until(() => run.status === 'succeeded');
  });

  test('a silent first connection is taken over without losing its run', async () => {
    hub.start({ takeoverAfterMs: 150 });
    const { secret } = issue();
    const first = agent(secret, { heartbeatMs: 60_000 });
    await first.agent.start();
    const run = enqueue({ steps: [{ sleep_ms: 2000 }, { message: 'fertig' }] });
    await until(() => run.status === 'running');
    const second = agent(secret);
    await second.agent.start();
    await until(() => first.fatal.length > 0);
    expect(first.fatal[0]).toContain('selben Token');
    await until(() => hub.isConnected(run.runnerId!));
    // The new hello without running runs did not give the run up.
    expect(run.status).not.toBe('failed');
    expect(run.exitReason).not.toBe('runner_lost');
  });
});
