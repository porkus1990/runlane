/** Reach of provider keys and Git tokens (HW-3): who gets a secret, and the audit trail. */
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import { hashToken, randomToken } from './auth/tokens.ts';
import { issueWorkerToken, WORKER_LABEL } from './runners/worker-token.ts';
import { mayRelease, readKeyScope } from './runs/key-scope.ts';
import { runService } from './runs/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

const KEY = 'sk-ant-api03-test-key-0123456789';
const GIT = 'github_pat_test_value_0123';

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
  await app.close();
  box.remove();
});

const send = (method: 'POST' | 'PATCH', url: string, payload: object) =>
  app.inject({ method, url, payload, cookies });

async function project(slug: string) {
  const created = (await send('POST', '/api/projects', { slug, name: slug })).json();
  await send('POST', `/api/projects/${slug}/repos`, {
    provider: 'github',
    owner: 'me',
    name: slug,
  });
  return { id: created.project.id as string, slug, column: created.columns[0].id as string };
}

async function connection(type: string, secret: string, config: object = {}) {
  const response = await send('POST', '/api/connections', { type, name: type, secret, config });
  expect(response.statusCode).toBe(201);
  return response.json().connection as { id: string };
}

type Host = { id: string; token: string | null; kind: 'embedded' | 'remote'; label?: boolean };
function runner(host: Host) {
  return app.ctx.repos.runners.create({
    name: `host-${host.id}`,
    kind: host.kind,
    token_id: host.token,
    capabilities: {
      executors: ['claude-code'],
      os: 'linux',
      tools: [],
      labels: host.label ? [WORKER_LABEL] : [],
    },
    limits: { max_parallel: 1, resources: {} },
  });
}

function boundToken(projectId: string | null) {
  return app.ctx.repos.apiTokens.create({
    name: 'runner',
    hash: hashToken(randomToken('wb_')),
    scopes: ['runner'],
    project_id: projectId,
    expires_at: null,
  }).id;
}

/** Queues a run in the project and lets the runner claim it. */
async function claim(p: { slug: string; column: string }, host: Parameters<typeof runner>[0]) {
  const { card } = (
    await send('POST', `/api/projects/${p.slug}/cards`, {
      column_id: p.column,
      kind: 'research',
      title: 'Aufgabe',
      body: 'x',
      agent_config: { executor: 'claude-code', approval_level: 'none' },
    })
  ).json();
  const run = runService(app.ctx).enqueue(card.id, { actor: 'system' });
  const row = runner(host);
  const assignment = await runService(app.ctx).claim(row);
  if (assignment) runService(app.ctx).cancel(run.id, 'system');
  app.ctx.repos.runners.delete(row.id);
  return assignment?.secrets ?? null;
}

const released = () => app.ctx.repos.auditLog.search({ action: 'run.secret_released', limit: 100 });

describe('projects scope', () => {
  test('a runner without a binding gets no key, a runner bound to the project does', async () => {
    const mine = await project('mine');
    const other = await project('other');
    const key = await connection('anthropic', KEY);
    await send('PATCH', `/api/connections/${key.id}`, {
      config: { use_for_runs: 'projects', run_projects: [mine.id] },
    });
    const global = boundToken(null);
    expect(await claim(mine, { id: 'g', kind: 'remote', token: global })).toEqual({});
    const own = boundToken(mine.id);
    expect(await claim(mine, { id: 'm', kind: 'remote', token: own })).toMatchObject({
      ANTHROPIC_API_KEY: KEY,
    });
    // Bound to a project that is not on the list, and listed project with a foreign binding.
    const foreign = boundToken(other.id);
    expect(await claim(other, { id: 'f', kind: 'remote', token: foreign })).toEqual({});
    expect(await claim(other, { id: 'e', kind: 'embedded', token: null })).toEqual({});
    expect(await claim(mine, { id: 'e2', kind: 'embedded', token: null })).toMatchObject({
      ANTHROPIC_API_KEY: KEY,
    });
  });

  test('a one-time worker token gets the key for its project only', async () => {
    const mine = await project('mine');
    const other = await project('other');
    const key = await connection('anthropic', KEY);
    await send('PATCH', `/api/connections/${key.id}`, {
      config: { use_for_runs: 'projects', run_projects: [mine.id] },
    });
    const worker = issueWorkerToken(app.ctx, {
      projectId: mine.id,
      runId: null,
      maxRuntimeMin: null,
    });
    expect(
      await claim(mine, { id: 'w', kind: 'remote', token: worker.token.id, label: true }),
    ).toMatchObject({ ANTHROPIC_API_KEY: KEY });
    const foreign = issueWorkerToken(app.ctx, {
      projectId: other.id,
      runId: null,
      maxRuntimeMin: null,
    });
    expect(
      await claim(other, { id: 'x', kind: 'remote', token: foreign.token.id, label: true }),
    ).toEqual({});
  });

  test('a Git token limited to projects goes to bound runners of that project only', async () => {
    const mine = await project('mine');
    const git = await connection('github', GIT);
    await send('PATCH', `/api/connections/${git.id}`, {
      config: { use_for_runs: 'projects', run_projects: [mine.id] },
    });
    expect(await claim(mine, { id: 'g', kind: 'remote', token: boundToken(null) })).toEqual({});
    expect(
      await claim(mine, { id: 'm', kind: 'remote', token: boundToken(mine.id) }),
    ).toMatchObject({ WERKBANK_GIT_TOKEN: GIT });
  });
});

describe('unchanged behaviour', () => {
  test('without a setting nothing changes: embedded gets the key, a global remote runner not', async () => {
    const mine = await project('mine');
    await connection('anthropic', KEY);
    expect(await claim(mine, { id: 'r', kind: 'remote', token: boundToken(null) })).toEqual({});
    expect(await claim(mine, { id: 'e', kind: 'embedded', token: null })).toMatchObject({
      ANTHROPIC_API_KEY: KEY,
    });
  });

  test('"all" still hands the key to every runner, and the diagnostics say so', async () => {
    const mine = await project('mine');
    const key = await connection('anthropic', KEY, { use_for_runs: 'all' });
    expect(await claim(mine, { id: 'r', kind: 'remote', token: boundToken(null) })).toMatchObject({
      ANTHROPIC_API_KEY: KEY,
    });
    const report = (await app.inject({ method: 'GET', url: '/api/diagnostics', cookies })).json();
    expect(report.notices).toContain('secrets_all_runners');
    await send('PATCH', `/api/connections/${key.id}`, { config: { use_for_runs: 'none' } });
    const after = (await app.inject({ method: 'GET', url: '/api/diagnostics', cookies })).json();
    expect(after.notices).not.toContain('secrets_all_runners');
  });

  test('a Git token without a setting still goes to every runner', async () => {
    const mine = await project('mine');
    await connection('github', GIT);
    expect(await claim(mine, { id: 'g', kind: 'remote', token: boundToken(null) })).toMatchObject({
      WERKBANK_GIT_TOKEN: GIT,
    });
  });
});

describe('audit and validation', () => {
  test('each hand-over is recorded once, without a value', async () => {
    const mine = await project('mine');
    const key = await connection('anthropic', KEY);
    const git = await connection('github', GIT);
    await claim(mine, { id: 'e', kind: 'embedded', token: null });
    const entries = released();
    expect(entries.map((e) => e.details['connection_id']).sort()).toEqual([git.id, key.id].sort());
    for (const entry of entries) {
      expect(entry.actor).toMatch(/^agent:/);
      expect(entry.target).toBe(entry.actor.slice('agent:'.length));
      expect(JSON.stringify(entry)).not.toContain(KEY);
      expect(JSON.stringify(entry)).not.toContain(GIT);
      expect(Object.keys(entry.details).sort()).toEqual(['connection_id', 'runner_id']);
    }
  });

  test('a runner that gets nothing leaves no entry', async () => {
    const mine = await project('mine');
    const key = await connection('anthropic', KEY);
    await send('PATCH', `/api/connections/${key.id}`, { config: { use_for_runs: 'none' } });
    await claim(mine, { id: 'e', kind: 'embedded', token: null });
    expect(released().filter((e) => e.details['connection_id'] === key.id)).toEqual([]);
  });

  test('unknown scopes and oversized lists are refused; a scope change keeps the check', async () => {
    const key = await connection('anthropic', KEY);
    const bad = await send('PATCH', `/api/connections/${key.id}`, {
      config: { use_for_runs: 'everyone' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('connections.invalid_run_scope');
    const long = await send('PATCH', `/api/connections/${key.id}`, {
      config: {
        use_for_runs: 'projects',
        run_projects: Array.from({ length: 101 }, (_, i) => `p${i}`),
      },
    });
    expect(long.statusCode).toBe(400);
    const wrong = await send('PATCH', `/api/connections/${key.id}`, {
      config: { use_for_runs: 'projects', run_projects: [1] },
    });
    expect(wrong.statusCode).toBe(400);
    app.ctx.repos.connections.update(key.id, { status: 'ok' });
    const ok = await send('PATCH', `/api/connections/${key.id}`, {
      config: { use_for_runs: 'projects', run_projects: ['a', 'a', 'b'] },
    });
    expect(ok.json().connection).toMatchObject({
      status: 'ok',
      config: { use_for_runs: 'projects', run_projects: ['a', 'b'] },
    });
  });
});

describe('decision', () => {
  const caller = (runnerKind: 'embedded' | 'remote' | 'cloud', tokenProjectId: string | null) => ({
    runnerKind,
    tokenProjectId,
    projectId: 'p1',
  });
  test('cloud runners and missing lists get nothing under "projects"', () => {
    const scope = readKeyScope({ use_for_runs: 'projects', run_projects: ['p1'] });
    expect(mayRelease(scope, caller('cloud', null), () => true)).toBe(false);
    expect(
      mayRelease(readKeyScope({ use_for_runs: 'projects' }), caller('embedded', null), () => true),
    ).toBe(false);
    expect(mayRelease(scope, caller('remote', 'p1'), () => false)).toBe(true);
    expect(mayRelease(scope, caller('remote', null), () => true)).toBe(false);
  });
});
