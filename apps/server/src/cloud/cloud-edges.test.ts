/** How cloud runs end when GitHub refuses, breaks or answers oddly. Nothing leaves the process. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Column, Run } from '@runlane/shared';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { actionsApi } from './actions-api.ts';
import { cloudRunner, MAX_PROMPT_CHARS, parseReport } from './runner.ts';

describe('actions API', () => {
  const repo = { owner: 'octo', name: 'demo' };
  const api = (answer: (path: string) => Response) =>
    actionsApi('t', (async (input: string) => answer(new URL(input).pathname)) as typeof fetch);
  const status = (code: number, headers: Record<string, string> = {}, body = '{"message":"m"}') =>
    api(() => new Response(body, { status: code, headers }));

  test.each<[number, Record<string, string>, string]>([
    [401, {}, 'unauthorized'],
    [403, {}, 'forbidden'],
    [403, { 'x-ratelimit-remaining': '0' }, 'rate_limited'],
    [403, { 'retry-after': '60' }, 'rate_limited'],
    [429, {}, 'rate_limited'],
    [404, {}, 'not_found'],
    [422, {}, 'rejected'],
  ])('a %i answer (%o) is %s', async (code, headers, expected) => {
    await expect(status(code, headers).getRun(repo, 1)).rejects.toMatchObject({
      code: expected,
      status: code,
    });
  });

  test('an unreadable error body still names the status', async () => {
    await expect(status(500, {}, '<html>').getRun(repo, 1)).rejects.toThrow('500');
    await expect(status(500, {}, '{}').getRun(repo, 1)).rejects.toThrow('GitHub antwortet');
  });

  test('a network failure does not leak the cause', async () => {
    const broken = actionsApi('t', (async () => {
      throw new Error('token t leaked');
    }) as typeof fetch);
    await expect(broken.getRun(repo, 1)).rejects.toThrow('GitHub ist nicht erreichbar.');
  });

  test('refuses names that would leave the repository', () => {
    const calls = vi.fn(() => new Response('{}'));
    expect(() => api(calls).getRun({ owner: '..', name: 'x' }, 1)).toThrow('Ungültiger');
    expect(() => api(calls).getRun({ owner: 'o', name: 'a/b' }, 1)).toThrow('Ungültiger');
    expect(calls).not.toHaveBeenCalled();
  });

  test('finds no workflow, but passes other errors on', async () => {
    expect(await status(404).hasWorkflow(repo)).toBe(false);
    await expect(status(401).findWorkflow(repo)).rejects.toMatchObject({ code: 'unauthorized' });
  });

  test('cancelling a finished run is fine, other refusals are not', async () => {
    await expect(status(409).cancel(repo, 1)).resolves.toBeUndefined();
    await expect(status(403).cancel(repo, 1)).rejects.toMatchObject({ code: 'forbidden' });
  });

  test.each<[string, (path: string) => Response, string]>([
    ['a ruleset', () => Response.json([{ type: 'update' }]), 'protected'],
    [
      'a classic protection',
      (path) => Response.json(path.includes('/rules/') ? [] : { protected: true }),
      'protected',
    ],
    ['nothing', (path) => Response.json(path.includes('/rules/') ? [] : {}), 'unprotected'],
    [
      'unreadable rules',
      (path) =>
        path.includes('/rules/')
          ? new Response('{}', { status: 403 })
          : Response.json({ protected: false }),
      'unprotected',
    ],
    ['no permission at all', () => new Response('{}', { status: 403 }), 'unknown'],
  ])('protection with %s', async (_name, answer, expected) => {
    expect(await api(answer).protection(repo, 'a/b')).toBe(expected);
  });

  test('a missing branch compares to null, other errors surface', async () => {
    expect(await status(404).compare(repo, 'main', 'x')).toBeNull();
    await expect(status(401).compare(repo, 'main', 'x')).rejects.toThrow();
  });
});

describe('report from the log', () => {
  test('keeps only sane numbers and a bounded summary', () => {
    expect(
      parseReport(
        JSON.stringify({
          summary: 's'.repeat(7000),
          cost_usd: 0.123,
          input_tokens: 1.6,
          output_tokens: -1,
          duration_ms: '5',
        }),
      ),
    ).toEqual({ summary: 's'.repeat(6000), cost_usd: 0.123, input_tokens: 2 });
    expect(parseReport('null')).toEqual({});
    expect(parseReport('{"summary":5}')).toEqual({});
    expect(parseReport('kaputt')).toBeNull();
  });
});

describe('cloud run', () => {
  let app: FastifyInstance;
  let cookies: Record<string, string>;
  let columns: Column[];
  const RUN_URL = 'https://github.com/octo/demo/actions/runs/7';

  /** A test replaces single answers; the rest is a run that succeeds. */
  let override: (path: string, method: string) => Response | undefined;
  let calls: string[];
  let finished: { conclusion: string | null; jobs: object[]; ahead: number; log: string };

  const encoded = (value: object) =>
    `RUNLANE_RESULT:${Buffer.from(JSON.stringify(value)).toString('base64')}`;

  const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const path = url.pathname.replace('/repos/octo/demo', '');
    calls.push(`${method} ${path}`);
    const given = override(path, method);
    if (given) return given;
    if (path.startsWith('/actions/workflows/') && method === 'GET') return Response.json({});
    if (path.startsWith('/rules/')) return Response.json([{ type: 'pull_request' }]);
    if (path.endsWith('/dispatches')) {
      return Response.json({ workflow_run_id: 7, html_url: RUN_URL });
    }
    if (path === '/actions/runs/7') {
      return Response.json({ status: 'completed', conclusion: finished.conclusion });
    }
    if (path === '/actions/runs/7/jobs') return Response.json({ jobs: finished.jobs });
    if (path.endsWith('/logs')) return new Response(finished.log);
    if (path.startsWith('/compare/')) return Response.json({ ahead_by: finished.ahead });
    if (path === '/pulls') {
      return Response.json({
        number: 1,
        state: 'open',
        title: 't',
        head: { ref: 'h', sha: 's' },
        base: { ref: 'main' },
      });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;

  async function api(method: 'POST' | 'PUT', url: string, payload: object = {}) {
    const response = await app.inject({ method, url, cookies, payload });
    expect(response.statusCode, response.body).toBeLessThan(300);
    return response.json();
  }

  beforeEach(async () => {
    override = () => undefined;
    calls = [];
    finished = {
      conclusion: 'success',
      jobs: [{ id: 5, name: 'claude' }],
      ahead: 1,
      log: encoded({ summary: 'Fertig.' }),
    };
    app = await createTestApp();
    cloudRunner(app.ctx).configure({ fetcher, pollMs: 5 });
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
    await api('PUT', '/api/cloud', { enabled: true });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  async function start(patch: object = {}, start: object = {}) {
    const { card } = await api('POST', '/api/projects/demo/cards', {
      column_id: columns.find((c) => c.name === 'Bereit')!.id,
      title: 'Aufgabe',
      body: 'Mach das.',
      agent_config: { executor: 'cloud-github' },
      ...patch,
    });
    await api('POST', `/api/cards/${card.id}/runs`, start);
    return card.id as string;
  }
  const run = (cardId: string): Run => app.ctx.repos.runs.listByCard(cardId)[0]!;
  const ended = async (cardId: string, status: string) => {
    await expect.poll(() => run(cardId).status, { timeout: 5000, interval: 10 }).toBe(status);
    return run(cardId);
  };
  const logs = (cardId: string) =>
    app.ctx.repos.runEvents
      .listByRun(run(cardId).id, -1)
      .filter((e) => e.type === 'log')
      .map((e) => String((e.payload as { message: string }).message));

  test.each([
    ['cancelled', 'cancelled'],
    ['timed_out', 'timed_out'],
    ['failure', 'failed'],
  ])('a workflow that ends as %s', async (conclusion, status) => {
    finished.conclusion = conclusion;
    const done = await ended(await start(), status);
    expect(done.exit_reason).toBe(`GitHub Actions: ${conclusion}`);
    expect(calls).not.toContain('POST /pulls');
  });

  test('a branch without commits ends without a pull request', async () => {
    finished.ahead = 0;
    finished.log = 'no result line';
    const done = await ended(await start(), 'succeeded');
    expect(done.result).toMatchObject({
      summary: 'Der Agent hat nichts geändert.',
      no_changes: true,
    });
    expect(calls).not.toContain('POST /pulls');
  });

  test('a pull request that cannot be opened fails but keeps the result', async () => {
    finished.log = '';
    override = (path) =>
      path === '/pulls' ? Response.json({ message: 'no' }, { status: 403 }) : undefined;
    const done = await ended(await start(), 'failed');
    expect(done.exit_reason).toContain('ist gepusht');
    expect(done.result?.summary).toContain('Änderungen auf dem Branch');
  });

  test('without the agent job there is no report to read', async () => {
    finished.jobs = [];
    await ended(await start(), 'succeeded');
    expect(calls.some((c) => c.endsWith('/logs'))).toBe(false);
  });

  test('an unreadable log is a warning, not a failure', async () => {
    override = (path) => (path.endsWith('/logs') ? Response.json({}, { status: 410 }) : undefined);
    const card = await start();
    await ended(card, 'succeeded');
    expect(logs(card).join('\n')).toContain('Ergebnis nicht lesbar');
  });

  test('each finished step is logged once, skipped ones not at all', async () => {
    const step = (number: number, conclusion: string | null, status = 'completed') => ({
      number,
      name: `S${number}`,
      status,
      conclusion,
    });
    finished.jobs = [
      {
        id: 5,
        name: 'claude',
        steps: [step(1, 'success'), step(2, 'skipped'), step(3, 'failure'), step(4, null)],
      },
      { id: 6, name: 'other', steps: [step(1, null, 'in_progress')] },
    ];
    const card = await start();
    await ended(card, 'succeeded');
    expect(logs(card).filter((m) => m.includes('›'))).toEqual([
      'claude › S1: fertig',
      'claude › S3: failure',
      'claude › S4: unbekannt',
    ]);
  });

  test('plugin tools are announced as unavailable', async () => {
    const card = await start({ agent_config: { executor: 'cloud-github', tools: ['x.y'] } });
    await expect.poll(() => run(card).status, { timeout: 5000 }).not.toBe('queued');
    await expect
      .poll(() => logs(card).join(), { timeout: 5000 })
      .toContain('Plugin-Werkzeuge gibt es bei Cloud-Läufen nicht.');
  });

  test('a prompt beyond the limit of GitHub is not sent', async () => {
    const card = await start({ body: 'x'.repeat(MAX_PROMPT_CHARS) });
    const done = await ended(card, 'failed');
    expect(done.exit_reason).toContain('zu lang für GitHub');
    expect(calls.some((c) => c.endsWith('/dispatches'))).toBe(false);
  });

  test('a refused dispatch ends the run with the answer of GitHub', async () => {
    override = (path) =>
      path.endsWith('/dispatches')
        ? Response.json({ message: 'Workflow is disabled' }, { status: 422 })
        : undefined;
    expect((await ended(await start(), 'failed')).exit_reason).toContain('Workflow is disabled');
  });

  test('passing trouble while watching is only a warning', async () => {
    let failures = 4;
    override = (path) =>
      path === '/actions/runs/7' && failures-- > 0
        ? Response.json({ message: 'oops' }, { status: 500 })
        : undefined;
    const card = await start();
    await ended(card, 'succeeded');
    expect(logs(card).filter((m) => m.includes('500'))).toHaveLength(4);
  });

  test('a lost token ends the run after the third try', async () => {
    override = (path) =>
      path === '/actions/runs/7'
        ? Response.json({ message: 'Bad credentials' }, { status: 401 })
        : undefined;
    const done = await ended(await start(), 'failed');
    expect(done.exit_reason).toContain('401');
    expect(calls.filter((c) => c === 'GET /actions/runs/7')).toHaveLength(3);
  });

  test('a run past its time is cancelled at GitHub', async () => {
    const now = Date.now();
    override = (path, method) => {
      if (path === '/actions/runs/7' && method === 'GET') {
        vi.spyOn(Date, 'now').mockReturnValue(now + 24 * 3_600_000);
        return Response.json({ status: 'queued', conclusion: null });
      }
      if (path === '/actions/runs/7/cancel') return Response.json({}, { status: 500 });
      return undefined;
    };
    const card = await start();
    const done = await ended(card, 'timed_out');
    expect(done.exit_reason).toBe('Zeitlimit erreicht');
    expect(calls).toContain('POST /actions/runs/7/cancel');
  });

  test('a webhook for another repository wakes nothing', async () => {
    cloudRunner(app.ctx).configure({ pollMs: 60_000 });
    let conclusion: string | null = null;
    override = (path) =>
      path === '/actions/runs/7'
        ? Response.json({ status: conclusion ? 'completed' : 'in_progress', conclusion })
        : undefined;
    const card = await start();
    await ended(card, 'running');
    await expect.poll(() => calls.filter((c) => c === 'GET /actions/runs/7/jobs').length).toBe(1);
    cloudRunner(app.ctx).nudge({ owner: 'octo', name: 'other' });
    cloudRunner(app.ctx).nudge({ owner: 'other', name: 'demo' });
    conclusion = 'success';
    expect(run(card).status).toBe('running');
    cloudRunner(app.ctx).nudge({ owner: 'octo', name: 'demo' });
    await ended(card, 'succeeded');
  });
});
