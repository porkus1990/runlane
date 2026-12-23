/** Cloud executor against a fake GitHub: nothing leaves the process. */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { Column, Run } from '@runlane/shared';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { cloudRunner, parseReport } from './runner.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let columns: Column[];
let github: ReturnType<typeof fakeGithub>;

const report = { summary: 'Fertig.', cost_usd: 0.42, input_tokens: 10, output_tokens: 5 };
const RUN_URL = 'https://github.com/octo/demo/actions/runs/77';

function fakeGithub() {
  const state = {
    status: 'queued',
    conclusion: null as string | null,
    workflow: true,
    /** Only the file of the Werkbank era exists (installed before the rename). */
    legacyWorkflow: false,
    /** Marker line the workflow prints. */
    marker: 'RUNLANE_RESULT',
    protected: false,
    ahead: 1,
    calls: [] as { method: string; path: string; body: Record<string, unknown> | null }[],
  };
  const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    expect(url.origin).toBe('https://api.github.com');
    const method = init.method ?? 'GET';
    const path = url.pathname.replace('/repos/octo/demo', '');
    state.calls.push({
      method,
      path,
      body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    });
    const json = (data: unknown, status = 200) => Response.json(data as object, { status });
    if (path === '/actions/workflows/runlane.yml') {
      return state.workflow && !state.legacyWorkflow
        ? json({})
        : json({ message: 'Not Found' }, 404);
    }
    if (path === '/actions/workflows/werkbank.yml') {
      return state.workflow && state.legacyWorkflow
        ? json({})
        : json({ message: 'Not Found' }, 404);
    }
    if (path.startsWith('/rules/branches/')) return json([]);
    if (path.startsWith('/branches/')) return json({ protected: state.protected });
    if (path.endsWith('/dispatches')) {
      return json({ workflow_run_id: 77, run_url: 'x', html_url: RUN_URL });
    }
    if (path === '/actions/runs/77') {
      return json({ status: state.status, conclusion: state.conclusion, html_url: RUN_URL });
    }
    if (path === '/actions/runs/77/jobs') {
      const step = { name: 'Claude Code', status: state.status, conclusion: 'success', number: 4 };
      return json({ jobs: [{ id: 5, name: 'claude', ...state, steps: [step] }] });
    }
    if (path === '/actions/jobs/5/logs') {
      const encoded = Buffer.from(JSON.stringify(report)).toString('base64');
      return new Response(`2026 echo "${state.marker}:$(jq)"\n2026 ${state.marker}:${encoded}\n`);
    }
    if (path === '/actions/runs/77/cancel') return json({}, 202);
    if (path.startsWith('/compare/')) {
      return json({ ahead_by: state.ahead, files: [{ filename: 'a.ts' }] });
    }
    if (path === '/pulls' && method === 'POST') {
      return json(
        {
          number: 3,
          html_url: 'https://github.com/octo/demo/pull/3',
          state: 'open',
          title: 't',
          head: { ref: 'runlane/demo-1', sha: 'abc' },
          base: { ref: 'main' },
        },
        201,
      );
    }
    return json({ message: 'unexpected' }, 500);
  }) as typeof fetch;
  return { state, fetcher };
}

async function api(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

beforeEach(async () => {
  github = fakeGithub();
  app = await createTestApp();
  cloudRunner(app.ctx).configure({ fetcher: github.fetcher, pollMs: 10 });
  await app.ready();
  cookies = await loginOwner(app);
  await api('POST', '/api/connections', {
    type: 'github',
    name: 'GitHub',
    secret: 'github_pat_test_value',
  });
  ({ columns } = await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' }));
  await api('POST', '/api/projects/demo/repos', {
    provider: 'github',
    owner: 'octo',
    name: 'demo',
  });
});
afterEach(() => app.close());

async function startCard(patch: object = {}) {
  await api('PUT', '/api/cloud', { enabled: true });
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: columns.find((c) => c.name === 'Bereit')!.id,
    title: 'Neue Funktion',
    body: 'Mach ${{ secrets.X }} "$(rm -rf /)"',
    agent_config: { executor: 'cloud-github' },
    ...patch,
  });
  await api('POST', `/api/cards/${card.id}/runs`, {});
  return card.id as string;
}

const run = (cardId: string): Run => app.ctx.repos.runs.listByCard(cardId)[0]!;
const calls = (suffix: string) => github.state.calls.filter((c) => c.path.endsWith(suffix));
const until = (check: () => unknown) =>
  expect.poll(check, { timeout: 5000, interval: 10 }).toBeTruthy();

describe('cloud-github', () => {
  test('is off until switched on', async () => {
    expect(await api('GET', '/api/cloud')).toMatchObject({ enabled: false });
    expect(app.ctx.repos.runners.list()).toEqual([]);
  });

  test('dispatches, follows the run and opens the pull request', async () => {
    const id = await startCard();
    await until(() => run(id).workdir === RUN_URL);
    const [dispatch] = calls('/dispatches');
    expect(dispatch!.body).toMatchObject({ ref: 'main', return_run_details: true });
    const inputs = dispatch!.body!.inputs as Record<string, string>;
    expect(inputs).toMatchObject({ run_id: run(id).id, base: 'main', max_budget_usd: '5' });
    expect(inputs.branch).toMatch(/^runlane\/demo-1/);
    expect(dispatch!.path).toContain('/workflows/runlane.yml/');
    // Card text travels unchanged as data.
    expect(inputs.prompt).toContain('"$(rm -rf /)"');
    expect(JSON.stringify(dispatch!.body)).not.toContain('github_pat_');

    github.state.status = 'in_progress';
    await until(() => run(id).status === 'running');
    github.state.status = 'completed';
    github.state.conclusion = 'success';
    await until(() => run(id).status === 'succeeded');

    expect(run(id)).toMatchObject({
      usage: { cost_usd: 0.42 },
      result: {
        summary: 'Fertig.',
        pr_url: 'https://github.com/octo/demo/pull/3',
        files_changed: ['a.ts'],
      },
    });
    await until(() => app.ctx.repos.cards.get(id)!.pr?.number === 3);
    const comments = app.ctx.repos.cardComments.listByCard(id).map((c) => c.body);
    expect(comments.filter((c) => c.includes('keinen Branch-Schutz'))).toHaveLength(1);
    const events = app.ctx.repos.runEvents.listByRun(run(id).id, -1);
    expect(JSON.stringify(events)).toContain('claude › Claude Code: fertig');
  });

  test('a research card gets no shell in the cloud', async () => {
    const id = await startCard({ kind: 'research' });
    await until(() => run(id).workdir);
    const inputs = calls('/dispatches')[0]!.body!.inputs as Record<string, string>;
    expect(inputs.shell).toBe('false');
  });

  test('a code card keeps it, without the new input', async () => {
    const id = await startCard();
    await until(() => run(id).workdir);
    expect(calls('/dispatches')[0]!.body!.inputs).not.toHaveProperty('shell');
  });

  test('cancel stops the run at GitHub', async () => {
    const id = await startCard();
    await until(() => run(id).workdir);
    await api('POST', `/api/runs/${run(id).id}/cancel`, {});
    await until(() => calls('/cancel').length === 1);
    expect(run(id).status).toBe('cancelled');
  });

  test('a failed workflow fails the run', async () => {
    github.state.status = 'completed';
    github.state.conclusion = 'failure';
    const id = await startCard();
    await until(() => run(id).status === 'failed');
    expect(run(id).exit_reason).toBe('GitHub Actions: failure');
    expect(calls('/pulls')).toHaveLength(0);
  });

  test('a missing workflow file is explained', async () => {
    github.state.workflow = false;
    const id = await startCard();
    await until(() => run(id).status === 'failed');
    expect(run(id).exit_reason).toContain('.github/workflows/runlane.yml');
    expect(calls('/dispatches')).toHaveLength(0);
  });

  test('a workflow installed before the rename still runs, on a werkbank/ branch', async () => {
    github.state.legacyWorkflow = true;
    github.state.marker = 'WERKBANK_RESULT';
    const id = await startCard();
    await until(() => run(id).workdir === RUN_URL);
    const [dispatch] = calls('/dispatches');
    expect(dispatch!.path).toContain('/workflows/werkbank.yml/');
    expect((dispatch!.body!.inputs as Record<string, string>).branch).toMatch(/^werkbank\/demo-1/);
    github.state.status = 'completed';
    github.state.conclusion = 'success';
    await until(() => run(id).status === 'succeeded');
    expect(run(id).result?.summary).toBe('Fertig.');
  });

  test('a default runner for local work does not block the cloud', async () => {
    app.ctx.repos.settings.setValue('default_runner', 'mein-pc');
    const id = await startCard();
    await until(() => run(id).workdir);
  });

  test('picks up a running workflow after a restart of the runner', async () => {
    const id = await startCard();
    await until(() => run(id).workdir);
    cloudRunner(app.ctx).stop();
    github.state.status = 'completed';
    github.state.conclusion = 'success';
    github.state.ahead = 0;
    cloudRunner(app.ctx).start();
    await until(() => run(id).status === 'succeeded');
    expect(calls('/dispatches')).toHaveLength(1);
    expect(run(id).result?.summary).toBe('Fertig.');
  });

  test('checks a repository', async () => {
    github.state.protected = true;
    const result = await api('POST', '/api/cloud/check', { project: 'demo' });
    expect(result).toEqual({
      repo: 'octo/demo',
      branch: 'main',
      workflow: true,
      protection: 'protected',
    });
  });

  test('a report from the log is taken only in the right shape', () => {
    expect(parseReport('{"summary":1,"cost_usd":-1,"input_tokens":2.4,"x":1}')).toEqual({
      input_tokens: 2,
    });
    expect(parseReport('kaputt')).toBeNull();
  });
});

describe('workflow template', () => {
  const source = readFileSync(new URL('runlane.yml', import.meta.url), 'utf8');
  /** The `run:` blocks, i.e. everything a shell executes. */
  const scripts = [...source.matchAll(/^( +)run: \|\n((?:(?:\1 {2}.*)?\n)+)/gm)].map((m) => m[2]!);

  test('never pastes an expression into a shell script', () => {
    expect(scripts.length).toBeGreaterThanOrEqual(4);
    for (const script of scripts) expect(script).not.toContain('${{');
  });

  test.skipIf(spawnSync('bash', ['-n', '-c', 'true']).status !== 0)('has valid shell', () => {
    for (const script of scripts) execFileSync('bash', ['-n'], { input: script });
  });

  test('withholds Bash when asked to', () => {
    expect(source).toContain(
      "inputs.shell == 'false' && 'Read,Edit,Write,Glob,Grep,WebFetch,WebSearch'",
    );
    expect(source).toContain("inputs.shell == 'false' && 'Bash' || 'Bash(git push:*)'");
  });

  test('gives the agent no write access', () => {
    const agent = source.slice(source.indexOf('  claude:'), source.indexOf('  publish:'));
    expect(agent).toContain('contents: read');
    expect(agent).not.toContain(': write');
  });
});
