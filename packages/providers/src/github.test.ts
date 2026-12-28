import { describe, expect, test } from 'vitest';
import {
  createGithubProvider,
  githubCloneUrl,
  parseGithubWebhook,
  signWebhook,
  verifyGithubSignature,
} from './github.ts';
import { createLocalProvider } from './local.ts';
import { rollupChecks } from './types.ts';

type Call = { method: string; path: string; body: unknown; auth: string | null };

/** Answers by `METHOD /path`; anything else is a 404. */
function fake(routes: Record<string, [number, unknown, Record<string, string>?]>) {
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    calls.push({
      method,
      path: url.pathname + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get('authorization'),
    });
    const [status, data, headers] = routes[`${method} ${url.pathname}${url.search}`] ??
      routes[`${method} ${url.pathname}`] ?? [404, {}];
    return new Response(JSON.stringify(data), { status, ...(headers ? { headers } : {}) });
  }) as typeof fetch;
  return { calls, provider: createGithubProvider({ token: 'tok', fetcher }) };
}

const repo = { owner: 'octo', name: 'demo' };
const rawPr = {
  number: 7,
  html_url: 'https://github.com/octo/demo/pull/7',
  state: 'closed',
  merged_at: '2026-12-12T10:00:00Z',
  title: 'T',
  head: { ref: 'runlane/x', sha: 'abc' },
  base: { ref: 'main' },
};

describe('github', () => {
  test('merge pins the approved head and requires GitHub confirmation', async () => {
    const path = '/repos/octo/demo/pulls/7/merge';
    const { provider, calls } = fake({ [`PUT ${path}`]: [200, { merged: true }] });
    await provider.mergePullRequest!(repo, 7, 'abc', 'squash');
    expect(calls[0]).toMatchObject({
      method: 'PUT',
      path,
      body: { sha: 'abc', merge_method: 'squash' },
    });
    const refused = fake({ [`PUT ${path}`]: [200, { merged: false }] });
    await expect(refused.provider.mergePullRequest!(repo, 7, 'abc', 'merge')).rejects.toMatchObject(
      { code: 'rejected' },
    );
  });
  test('optional CSS capture size is parsed as numbers and invalid dimensions are ignored', async () => {
    for (const [size, expected] of [
      ['324x212.78125', { width: 324, height: 212.78125 }],
      ['0x0', undefined],
      ['9x99999', undefined],
      ['100% auto', undefined],
    ] as const) {
      const { provider } = fake({
        'GET /repos/octo/demo/pulls/7': [200, { ...rawPr, body: 'Runlane-Preview-Size: ' + size }],
      });
      expect((await provider.getPullRequest(repo, 7)).previewSize).toEqual(expected);
    }
  });
  test('a merged pull request is not just closed', async () => {
    const { provider, calls } = fake({ 'GET /repos/octo/demo/pulls/7': [200, rawPr] });
    expect(await provider.getPullRequest(repo, 7)).toMatchObject({ state: 'merged', number: 7 });
    expect(calls[0]?.auth).toBe('Bearer tok');
  });

  test('opening twice returns the existing pull request', async () => {
    const { provider } = fake({
      'POST /repos/octo/demo/pulls': [422, { message: 'Validation Failed' }],
      'GET /repos/octo/demo/pulls': [200, [{ ...rawPr, state: 'open', merged_at: null }]],
    });
    const pr = { head: 'runlane/x', base: 'main', title: 'T', body: '' };
    expect(await provider.openPullRequest(repo, pr)).toMatchObject({ number: 7, state: 'open' });
  });

  test('a job GitHub refused to start is "not run", a real failure stays red', async () => {
    const run = (id: number, conclusion = 'failure') => ({
      id,
      name: 'CI',
      status: 'completed',
      conclusion,
      html_url: null,
      app: { slug: 'github-actions' },
      output: { annotations_count: 1 },
    });
    const refused = [
      {
        path: '.github',
        message: 'The job was not started because recent account payments failed',
      },
    ];
    const checks = async (runs: object[], second: object[] = [], steps: object[] = []) =>
      rollupChecks(
        await fake({
          'GET /repos/octo/demo/commits/abc/check-runs': [200, { check_runs: runs }],
          'GET /repos/octo/demo/check-runs/1/annotations': [200, refused],
          'GET /repos/octo/demo/actions/jobs/1': [200, { steps }],
          'GET /repos/octo/demo/check-runs/2/annotations': [200, second],
          'GET /repos/octo/demo/commits/abc/status': [200, { statuses: [] }],
        }).provider.listChecks(repo, 'abc'),
      );
    expect(await checks([run(1), run(3, 'skipped')])).toBe('not_run');
    // An annotation of the same words from a job that did run changes nothing.
    expect(await checks([run(1)], [], [{ name: 'Test' }])).toBe('failure');
    expect(await checks([run(1), run(2)], [{ path: 'a.ts', message: 'Test failed' }])).toBe(
      'failure',
    );
  });

  test('falls back to workflow runs when check runs are refused', async () => {
    const run = { name: 'CI', status: 'completed', conclusion: 'failure', html_url: null };
    const { provider } = fake({
      'GET /repos/octo/demo/commits/abc/check-runs': [403, { message: 'forbidden' }],
      'GET /repos/octo/demo/actions/runs': [200, { workflow_runs: [run] }],
      'GET /repos/octo/demo/commits/abc/status': [
        200,
        { statuses: [{ context: 'ext', state: 'pending', target_url: null }] },
      ],
    });
    expect(rollupChecks(await provider.listChecks(repo, 'abc'))).toBe('failure');
  });

  test('follows pagination only within the API', async () => {
    const raw = { name: 'a', full_name: 'octo/a', owner: { login: 'octo' }, archived: false };
    const { provider, calls } = fake({
      'GET /user/repos': [200, [raw], { link: '<https://evil.example/x>; rel="next"' }],
    });
    expect(await provider.listRepos()).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  test('reads multiple diff pages and leaves binary patch text absent', async () => {
    const path = '/repos/octo/demo/pulls/7/files';
    const { provider, calls } = fake({
      [`GET ${path}?per_page=100`]: [
        200,
        [{ filename: 'app.ts', additions: 1, deletions: 1, patch: '-old\n+new' }],
        { link: `<https://api.github.com${path}?page=2>; rel="next"` },
      ],
      [`GET ${path}?page=2`]: [200, [{ filename: 'asset.png', additions: 0, deletions: 0 }]],
    });
    expect(await provider.pullFiles!(repo, 7)).toEqual([
      { filename: 'app.ts', additions: 1, deletions: 1, patch: '-old\n+new' },
      { filename: 'asset.png', additions: 0, deletions: 0 },
    ]);
    expect(calls.map(({ path }) => path)).toEqual([
      '/repos/octo/demo/pulls/7/files?per_page=100',
      '/repos/octo/demo/pulls/7/files?page=2',
    ]);
  });

  test('distinguishes an unreadable diff from an empty diff and preserves unknown checks', async () => {
    const { provider } = fake({
      'GET /repos/octo/demo/pulls/7/files': [403, {}],
      'GET /repos/octo/demo/commits/abc/check-runs': [403, {}],
      'GET /repos/octo/demo/actions/runs': [403, {}],
      'GET /repos/octo/demo/commits/abc/status': [403, {}],
    });
    await expect(provider.pullFiles!(repo, 7)).rejects.toMatchObject({ code: 'forbidden' });
    expect(rollupChecks(await provider.listChecks(repo, 'abc'))).toBe('none');
  });

  test('refuses names that would change the path', async () => {
    const { provider, calls } = fake({});
    await expect(provider.getRepo('..', 'x')).rejects.toThrow('Ungültig');
    expect(await provider.getFile(repo, '../../secret')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test('the clone address carries the token only when asked', () => {
    expect(githubCloneUrl(repo)).toBe('https://github.com/octo/demo.git');
    expect(githubCloneUrl(repo, 'tok')).toBe('https://x-access-token:tok@github.com/octo/demo.git');
  });
});

describe('webhooks', () => {
  test('verifies the signature of GitHub’s documented example', () => {
    const secret = "It's a Secret to Everybody";
    const signature = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';
    const request = { headers: { 'x-hub-signature-256': signature }, body: 'Hello, World!' };
    expect(signWebhook(secret, 'Hello, World!')).toBe(signature);
    expect(verifyGithubSignature(secret, request)).toBe(true);
    expect(verifyGithubSignature(secret, { ...request, body: 'Hello' })).toBe(false);
    expect(verifyGithubSignature('other', request)).toBe(false);
    expect(verifyGithubSignature(secret, { headers: {}, body: '' })).toBe(false);
  });

  test('names the repository and pull requests', () => {
    const body = JSON.stringify({
      repository: { name: 'demo', owner: { login: 'octo' } },
      check_suite: { pull_requests: [{ number: 7 }] },
    });
    expect(parseGithubWebhook({ headers: { 'x-github-event': 'check_suite' }, body })).toEqual([
      { type: 'checks', repo, numbers: [7] },
    ]);
    expect(parseGithubWebhook({ headers: { 'x-github-event': 'ping' }, body })).toEqual([]);
    expect(parseGithubWebhook({ headers: {}, body: 'nope' })).toEqual([]);
  });
});

test('the local provider has no pull requests', async () => {
  const local = createLocalProvider();
  const pr = { head: 'a', base: 'main', title: 't', body: '' };
  await expect(local.openPullRequest(repo, pr)).rejects.toMatchObject({ code: 'unsupported' });
});

test('review previews are bounded PNGs fetched at the reviewed SHA', async () => {
  const content =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const { provider, calls } = fake({
    'GET /repos/octo/demo/contents/.runlane/after.png?ref=abc': [
      200,
      { type: 'file', encoding: 'base64', content },
    ],
    'GET /repos/octo/demo/contents/.runlane/before.png?ref=abc': [
      200,
      { type: 'file', encoding: 'base64', content: Buffer.from('<html>').toString('base64') },
    ],
  });
  expect(await provider.reviewImage!(repo, 'abc', 'after')).toBe(
    'data:image/png;base64,' + content,
  );
  expect(await provider.reviewImage!(repo, 'abc', 'before')).toBeNull();
  expect(calls).toHaveLength(2);
});
