/** Refusals, odd answers and sparse data of the GitHub adapter, against a fake fetch. */
import { describe, expect, test } from 'vitest';
import { createGithubProvider, githubCloneUrl, parseGithubWebhook, signWebhook } from './github.ts';

const repo = { owner: 'octo', name: 'demo' };
const base = '/repos/octo/demo';
const API = 'https://api.github.com';
type Answer = [status: number, body?: unknown, headers?: Record<string, string>];

/** Answers by `METHOD /path`, with or without the query; anything else is a 404. */
function fake(routes: Record<string, Answer>, options: { webhookSecret?: string } = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fetcher = (async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method!;
    calls.push({
      method,
      path: url.pathname + url.search,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    const [status, body, headers] = routes[`${method} ${url.pathname}${url.search}`] ??
      routes[`${method} ${url.pathname}`] ?? [404, { message: 'Not Found' }];
    return new Response(status === 304 ? null : JSON.stringify(body ?? {}), {
      status,
      headers: headers ?? {},
    });
  }) as typeof fetch;
  return { calls, provider: createGithubProvider({ token: 'tok', fetcher, ...options }) };
}

const rawRepo = { name: 'demo', owner: { login: 'octo' }, description: null, archived: false };
const rawPr = {
  number: 1,
  state: 'open',
  title: 'T',
  head: { ref: 'x', sha: 's' },
  base: { ref: 'main' },
};
const rawIssue = { number: 1, title: 'I', body: null, state: 'open', labels: [], html_url: 'u' };

describe('errors', () => {
  test.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [422, 'rejected'],
  ])('a %i answer is %s and names what was wrong', async (status, code) => {
    const { provider } = fake({
      [`POST ${base}/issues`]: [
        status,
        { message: 'Nein', errors: [{ message: 'a' }, { field: 'title', code: 'missing' }] },
      ],
    });
    await expect(provider.createIssue(repo, { title: '' })).rejects.toMatchObject({
      code,
      message: `GitHub antwortet mit ${status}: Nein – a; title missing`,
    });
  });

  test('an error page without JSON is still reported', async () => {
    const provider = createGithubProvider({
      token: 't',
      fetcher: (async () => new Response('<html>', { status: 422 })) as typeof fetch,
    });
    await expect(provider.createIssue(repo, { title: 'x' })).rejects.toThrow('ohne Meldung');
  });

  test('a rate limit carries the time to wait', async () => {
    const { provider } = fake({
      [`POST ${base}/issues`]: [429, {}, { 'retry-after': '7' }],
    });
    await expect(provider.createIssue(repo, { title: 'x' })).rejects.toMatchObject({
      code: 'rate_limited',
      retry_after_ms: 7000,
    });
  });

  test('a write that fails on the network is not repeated', async () => {
    let attempts = 0;
    const provider = createGithubProvider({
      token: 'secret-token',
      fetcher: (async () => {
        attempts++;
        throw new Error('secret-token');
      }) as typeof fetch,
    });
    await expect(provider.createIssue(repo, { title: 'x' })).rejects.toMatchObject({
      code: 'network',
      message: 'GitHub ist nicht erreichbar.',
    });
    expect(attempts).toBe(1);
  });

  test('a 304 to an unconditional request is an error', async () => {
    await expect(
      fake({ [`GET ${base}`]: [304] }).provider.getRepo('octo', 'demo'),
    ).rejects.toMatchObject({ code: 'rejected', status: 304 });
  });
});

describe('lists', () => {
  test('follows only links within the API', async () => {
    const { provider, calls } = fake({
      'GET /user/repos': [
        200,
        [rawRepo],
        { link: '<https://evil.test/next>; rel="next", <https://x>; rel="last"' },
      ],
    });
    expect(await provider.listRepos()).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  test('a list without end is an error, the repository picker just stops', async () => {
    const link = { link: `<${API}/more>; rel="next"` };
    const open = fake({
      [`GET ${base}/pulls`]: [200, [], link],
      'GET /more': [200, [], link],
    });
    await expect(open.provider.listOpenPullRequests!(repo)).rejects.toThrow('mehr als 20 Seiten');
    expect(open.calls).toHaveLength(20);
    const repos = fake({ 'GET /user/repos': [200, [], link], 'GET /more': [200, [], link] });
    expect(await repos.provider.listRepos()).toEqual([]);
  });

  test('filters archived repositories and other owners', async () => {
    const { provider } = fake({
      'GET /user/repos': [200, [rawRepo, { ...rawRepo, name: 'old', archived: true }]],
    });
    expect((await provider.listRepos({ owner: 'OCTO' })).map((r) => r.name)).toEqual(['demo']);
    expect(await provider.listRepos({ includeArchived: true })).toHaveLength(2);
    expect(await provider.listRepos({ owner: 'other' })).toEqual([]);
  });

  test('issues keep their labels, skip pull requests and continue after a cut', async () => {
    const issue = {
      ...rawIssue,
      labels: ['a', { name: 'b' }, {}],
      updated_at: '2026-12-01T00:00:00Z',
    };
    const next = { link: `<${API}${base}/issues?p=2>; rel="next"` };
    const { provider } = fake({
      [`GET ${base}/issues`]: [200, [issue, { ...rawIssue, number: 2, pull_request: {} }], next],
    });
    const cut = await provider.syncIssues!(repo, { maxPages: 1, since: '2026-01-01T00:00:00Z' });
    expect(cut).toMatchObject({ truncated: true, nextPage: 2, loaded: 2, etag: null });
    expect(cut.issues).toEqual([
      {
        number: 1,
        title: 'I',
        body: '',
        state: 'open',
        labels: ['a', 'b', ''],
        url: 'u',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ]);
  });

  test('later pages are never asked conditionally', async () => {
    const { provider } = fake({ [`GET ${base}/issues`]: [200, [], { etag: '"x"' }] });
    expect(await provider.syncIssues!(repo, { page: 3, etag: '"old"' })).toMatchObject({
      notModified: false,
      etag: null,
    });
    expect(await provider.syncIssues!(repo)).toMatchObject({ etag: '"x"' });
  });

  test('an unchanged list keeps the known ETag', async () => {
    const { provider } = fake({ [`GET ${base}/issues`]: [304] });
    expect(await provider.syncIssues!(repo, { etag: '"a"' })).toMatchObject({
      notModified: true,
      etag: '"a"',
      issues: [],
    });
  });

  test('comments of a deleted user have a name and empty text', async () => {
    const { provider } = fake({
      [`GET ${base}/issues/1/comments`]: [
        200,
        [{ id: 1, body: null, user: null, created_at: 'now' }],
      ],
      [`POST ${base}/issues/1/comments`]: [
        201,
        { id: 2, body: 'x', user: { login: 'me' }, created_at: 'now' },
      ],
    });
    expect(await provider.listIssueComments!(repo, 1)).toEqual([
      { id: 1, body: '', author: 'unbekannt', created_at: 'now' },
    ]);
    expect(await provider.commentIssue(repo, 1, 'x')).toMatchObject({ id: 2, author: 'me' });
  });

  test('changed files without a patch have none', async () => {
    const { provider } = fake({
      [`GET ${base}/pulls/1/files`]: [
        200,
        [
          { filename: 'a', additions: 1, deletions: 0, patch: '+a', sha: 'x' },
          { filename: 'b.png', additions: 0, deletions: 0 },
        ],
      ],
    });
    expect(await provider.pullFiles!(repo, 1)).toEqual([
      { filename: 'a', additions: 1, deletions: 0, patch: '+a' },
      { filename: 'b.png', additions: 0, deletions: 0 },
    ]);
  });
});

describe('repositories and files', () => {
  test('creates for the user or an organisation', async () => {
    const { provider, calls } = fake({
      'GET /user': [200, { login: 'me' }],
      'POST /user/repos': [201, rawRepo],
      'POST /orgs/team/repos': [201, rawRepo],
      'POST /repos/octo/tpl/generate': [201, rawRepo],
    });
    await provider.createRepo({ name: 'demo', private: true });
    await provider.createRepo({ name: 'demo', private: true, owner: 'ME' });
    await provider.createRepo({ name: 'demo', private: true, owner: 'team' });
    const template = { owner: 'octo', name: 'tpl' };
    await provider.createRepo({ name: 'demo', private: false, template });
    await provider.createRepo({ name: 'demo', private: false, template, owner: 'team' });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
      '/user/repos',
      '/user/repos',
      '/orgs/team/repos',
      '/repos/octo/tpl/generate',
      '/repos/octo/tpl/generate',
    ]);
    expect(calls.at(-1)!.body).toMatchObject({ owner: 'team' });
    expect(calls.at(-2)!.body).not.toHaveProperty('owner');
    await expect(provider.createRepo({ name: '../x', private: true })).rejects.toThrow();
  });

  test('reads only base64 files and never leaves the repository', async () => {
    const { provider, calls } = fake({
      [`GET ${base}/contents/a`]: [200, { encoding: 'none' }],
      [`GET ${base}/contents/b`]: [200, { encoding: 'base64' }],
      [`GET ${base}/contents/c%20d`]: [200, { encoding: 'base64', content: 'aGk=' }],
      [`GET ${base}/contents/e`]: [403],
    });
    expect(await provider.getFile(repo, 'a')).toBeNull();
    expect(await provider.getFile(repo, 'b')).toBeNull();
    expect(await provider.getFile(repo, 'c d')).toBe('hi');
    expect(await provider.getReadme(repo)).toBeNull();
    await expect(provider.getFile(repo, 'e')).rejects.toMatchObject({ code: 'forbidden' });
    const before = calls.length;
    expect(await provider.getFile(repo, 'a/../../x')).toBeNull();
    expect(calls).toHaveLength(before);
  });

  test('a review image has to be a small, plausible PNG', async () => {
    const png = (width: number, height: number, length = 40) => {
      const bytes = Buffer.alloc(length);
      Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
      if (length >= 24) {
        bytes.writeUInt32BE(width, 16);
        bytes.writeUInt32BE(height, 20);
      }
      return bytes;
    };
    const image = async (file: object) => {
      const { provider } = fake({ [`GET ${base}/contents/.runlane/after.png`]: [200, file] });
      return provider.reviewImage!(repo, 'sha', 'after');
    };
    const file = (bytes: Buffer) => ({
      type: 'file',
      encoding: 'base64',
      content: bytes.toString('base64'),
    });
    expect(await image(file(png(10, 10)))).toMatch(/^data:image\/png;base64,/);
    for (const refused of [
      { ...file(png(10, 10)), type: 'symlink' },
      { ...file(png(10, 10)), encoding: 'none' },
      { type: 'file', encoding: 'base64' },
      { type: 'file', encoding: 'base64', content: 'A'.repeat(1_500_001) },
      file(png(10, 10, 20)),
      file(png(10, 10, 1_048_577)),
      file(Buffer.alloc(40)),
      file(png(5000, 5000)),
    ]) {
      expect(await image(refused)).toBeNull();
    }
  });

  test('reads the preview label of a pull request', async () => {
    const { provider } = fake({
      [`GET ${base}/pulls/1`]: [
        200,
        { ...rawPr, merged: true, body: 'Runlane-Preview: https://demo.example.org/x' },
      ],
    });
    expect(await provider.getPullRequest(repo, 1)).toMatchObject({
      state: 'merged',
      previewPath: 'demo.example.org/x',
    });
  });

  test('clone address with an encoded token', () => {
    expect(githubCloneUrl(repo)).toBe('https://github.com/octo/demo.git');
    expect(githubCloneUrl(repo, 'a/b')).toBe(
      'https://x-access-token:a%2Fb@github.com/octo/demo.git',
    );
  });
});

describe('pull requests and checks', () => {
  const pr = { head: 'x', base: 'main', title: 'T', body: '' };

  test('takes the existing pull request after a 422, else reports it', async () => {
    const found = fake({
      [`POST ${base}/pulls`]: [422, {}],
      [`GET ${base}/pulls`]: [200, [rawPr]],
    });
    expect((await found.provider.openPullRequest(repo, pr)).number).toBe(1);
    const none = fake({ [`POST ${base}/pulls`]: [422, {}], [`GET ${base}/pulls`]: [200, []] });
    await expect(none.provider.openPullRequest(repo, pr)).rejects.toMatchObject({ status: 422 });
    const refused = fake({ [`POST ${base}/pulls`]: [403, {}] });
    await expect(refused.provider.openPullRequest(repo, pr)).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(refused.calls).toHaveLength(1);
  });

  test('falls back to workflow runs when check runs are refused', async () => {
    const run = (conclusion: string | null, status = 'completed') => ({
      name: null,
      status,
      conclusion,
      html_url: null,
    });
    const { provider } = fake({
      [`GET ${base}/commits/s/check-runs`]: [403],
      [`GET ${base}/actions/runs`]: [
        200,
        { workflow_runs: [run('neutral'), run('failure'), run(null, 'queued'), run(null)] },
      ],
      [`GET ${base}/commits/s/status`]: [
        200,
        {
          statuses: [
            { context: 'a', state: 'success', target_url: null },
            { context: 'b', state: 'pending', target_url: null },
            { context: 'c', state: 'error', target_url: null },
          ],
        },
      ],
    });
    const checks = await provider.listChecks(repo, 's');
    expect(checks.map((c) => c.state)).toEqual([
      'success',
      'failure',
      'pending',
      'failure',
      'success',
      'pending',
      'failure',
    ]);
    expect(checks[0]!.name).toBe('Check');
  });

  test('has no checks when nothing may be read, but reports a lost token', async () => {
    expect(await fake({}).provider.listChecks(repo, 's')).toEqual([]);
    await expect(
      fake({ [`GET ${base}/commits/s/check-runs`]: [401] }).provider.listChecks(repo, 's'),
    ).rejects.toMatchObject({ code: 'unauthorized' });
  });
});

describe('webhooks', () => {
  const deliver = (event: string, payload: object | string) =>
    parseGithubWebhook({
      headers: { 'x-github-event': [event] },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });
  const repository = { name: 'demo', owner: { login: 'octo' } };

  test('without a secret no delivery is accepted', () => {
    const body = '{}';
    const headers = { 'x-hub-signature-256': signWebhook('s', body) };
    expect(fake({}).provider.verifyWebhook({ headers, body })).toBe(false);
    expect(fake({}, { webhookSecret: 's' }).provider.verifyWebhook({ headers, body })).toBe(true);
    expect(fake({}, { webhookSecret: 's' }).provider.verifyWebhook({ headers: {}, body })).toBe(
      false,
    );
  });

  test.each<[string, object | string, object[]]>([
    ['pull_request_review', {}, [{ type: 'pull_request', numbers: [] }]],
    ['check_suite', { check_suite: {} }, [{ type: 'checks', numbers: [] }]],
    [
      'check_run',
      { check_run: { pull_requests: [{ number: 2 }, {}] } },
      [{ type: 'checks', numbers: [2] }],
    ],
    ['issues', {}, [{ type: 'issues', numbers: [] }]],
    ['issue_comment', { issue: { number: 4, pull_request: {} } }, []],
    ['workflow_run', {}, [{ type: 'checks', numbers: [] }]],
    ['push', {}, []],
  ])('reads a %s delivery', (event, payload, events) => {
    expect(deliver(event, { repository, ...(payload as object) })).toEqual(
      events.map((e) => ({ repo, ...e })),
    );
  });

  test('ignores what names no repository', () => {
    for (const body of ['kaputt', 'null', '{}', { repository: { name: 'demo' } }]) {
      expect(deliver('issues', body)).toEqual([]);
    }
  });
});
