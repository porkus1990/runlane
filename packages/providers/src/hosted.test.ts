/** Gitea and GitLab against a fake HTTP server; no real tokens. */
import { describe, expect, test } from 'vitest';
import { isBelow, parseBaseUrl } from './base-url.ts';
import { createGiteaProvider, signGiteaWebhook } from './gitea.ts';
import { createGitlabProvider, signGitlabWebhook } from './gitlab.ts';
import { createHostedProvider } from './hosted.ts';

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

type Answer = [status: number, body?: unknown, headers?: Record<string, string>];

/** Answers by `METHOD url`; a list is used up one by one. */
function server(answers: Record<string, Answer | Answer[]>) {
  const calls: Call[] = [];
  const fetcher = (async (input: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    expect(init.redirect).toBe('manual');
    calls.push({
      method,
      url: input,
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    let answer = answers[`${method} ${input}`] ?? [404, { message: 'no' }];
    if (Array.isArray(answer[0])) answer = (answer as Answer[]).shift()!;
    const [status, body, headers] = answer as Answer;
    return new Response(status === 204 ? null : JSON.stringify(body ?? {}), {
      status,
      headers: headers ?? {},
    });
  }) as typeof fetch;
  return { calls, fetcher };
}

const repo = { owner: 'me', name: 'demo' };

describe('server address', () => {
  test.each([
    ['https://git.example.org/', 'https://git.example.org'],
    ['https://example.org:8443/gitea//', 'https://example.org:8443/gitea'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['http://127.0.0.1:3000', 'http://127.0.0.1:3000'],
  ])('%s is accepted', (input, base) => expect(parseBaseUrl(input)).toBe(base));

  test.each([
    'http://git.example.org',
    'http://localhost.example.org',
    'https://user:pw@git.example.org',
    'https://git.example.org?x=1',
    'https://git.example.org#x',
    'https://good.example\\@evil.example',
    'ssh://git.example.org',
    'https:git.example.org',
    'git.example.org',
    '',
    undefined,
  ])('%s is refused', (input) => expect(() => parseBaseUrl(input)).toThrow());

  test('only addresses below it count', () => {
    const base = 'https://example.org/git';
    expect(isBelow(base, 'https://example.org/git/a/b.git')).toBe(true);
    for (const url of [
      'https://example.org/gitx/a.git',
      'https://example.org/git/../a.git',
      'https://example.org.evil.test/git/a.git',
      'http://example.org/git/a.git',
      'https://example.org:444/git/a.git',
    ]) {
      expect(isBelow(base, url), url).toBe(false);
    }
  });

  test('a self-hosted provider needs one', () => {
    expect(() => createHostedProvider('gitea', { token: 't' })).toThrow();
    expect(createHostedProvider('github', { token: 't' }).id).toBe('github');
  });
});

describe('gitea', () => {
  const api = 'https://git.example.org/api/v1';
  const raw = {
    number: 3,
    state: 'open',
    title: 'T',
    merged: false,
    head: { ref: 'werkbank/x', sha: 'abc', repo: { full_name: 'me/demo' } },
    base: { ref: 'main' },
  };
  const make = (answers: Record<string, Answer | Answer[]>) => {
    const fake = server(answers);
    const provider = createGiteaProvider({
      baseUrl: 'https://git.example.org/',
      token: 'tok-gitea',
      webhookSecret: 'hook',
      fetcher: fake.fetcher,
    });
    return { ...fake, provider };
  };

  test('opens a pull request, or takes the one that exists', async () => {
    const list: Answer = [200, [raw]];
    const { provider, calls } = make({
      [`POST ${api}/repos/me/demo/pulls`]: [409, { message: 'exists' }],
      [`GET ${api}/repos/me/demo/pulls?state=open&limit=50&page=1`]: list,
    });
    const pr = await provider.openPullRequest(repo, {
      head: 'werkbank/x',
      base: 'main',
      title: 'T',
      body: 'B',
    });
    expect(pr).toMatchObject({
      number: 3,
      url: 'https://git.example.org/me/demo/pulls/3',
      state: 'open',
      head_sha: 'abc',
    });
    expect(calls[0]!.headers.Authorization).toBe('token tok-gitea');
    expect(await provider.findPullRequest(repo, 'other')).toBeNull();
  });

  test('a merged pull request and its checks', async () => {
    const { provider } = make({
      [`GET ${api}/repos/me/demo/pulls/3`]: [200, { ...raw, state: 'closed', merged: true }],
      [`GET ${api}/repos/me/demo/commits/abc/status?limit=50`]: [
        200,
        {
          statuses: [
            { context: 'ci', status: 'success', target_url: '' },
            { context: 'lint', status: 'error', target_url: 'https://x.test' },
            { context: 'e2e', status: 'pending', target_url: null },
          ],
        },
      ],
    });
    expect((await provider.getPullRequest(repo, 3)).state).toBe('merged');
    expect((await provider.listChecks(repo, 'abc')).map((c) => c.state)).toEqual([
      'success',
      'failure',
      'pending',
    ]);
  });

  test('pages with its own address, never with the one of the Link header', async () => {
    const entry = {
      name: 'demo',
      full_name: 'me/demo',
      owner: { login: 'me' },
      archived: false,
    };
    const { provider, calls } = make({
      [`GET ${api}/user/repos?limit=50&page=1`]: [
        200,
        [entry],
        { link: '<https://evil.test/x>; rel="next"' },
      ],
      [`GET ${api}/user/repos?limit=50&page=2`]: [200, [entry]],
    });
    expect(await provider.listRepos()).toHaveLength(2);
    expect(calls.every((c) => c.url.startsWith(`${api}/`))).toBe(true);
  });

  test('does not follow a redirect', async () => {
    const { provider, calls } = make({
      [`GET ${api}/repos/me/demo`]: [302, {}, { location: 'https://evil.test/' }],
    });
    await expect(provider.getRepo('me', 'demo')).rejects.toMatchObject({ code: 'rejected' });
    expect(calls).toHaveLength(1);
  });

  test('refuses traversal in names', async () => {
    const { provider, calls } = make({});
    await expect(provider.getRepo('..', 'demo')).rejects.toThrow();
    expect(await provider.getFile(repo, '../x')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test('checks the signature and reads the delivery', () => {
    const { provider } = make({});
    const body = JSON.stringify({
      repository: { name: 'demo', owner: { login: 'me' } },
      pull_request: { number: 3 },
    });
    const signature = signGiteaWebhook('hook', body);
    for (const header of ['x-gitea-signature', 'x-forgejo-signature']) {
      expect(provider.verifyWebhook({ headers: { [header]: signature }, body })).toBe(true);
    }
    expect(provider.verifyWebhook({ headers: { 'x-gitea-signature': 'no' }, body })).toBe(false);
    expect(provider.parseWebhook({ headers: { 'x-gitea-event': 'pull_request' }, body })).toEqual([
      { type: 'pull_request', repo, numbers: [3] },
    ]);
  });
});

describe('gitlab', () => {
  const api = 'https://gl.example.org/api/v4';
  const nested = { owner: 'group/sub', name: 'demo' };
  const project = `${api}/projects/group%2Fsub%2Fdemo`;
  const mr = {
    iid: 7,
    state: 'opened',
    title: 'T',
    source_branch: 'werkbank/x',
    target_branch: 'main',
    sha: 'abc',
    source_project_id: 1,
    target_project_id: 1,
  };
  const make = (answers: Record<string, Answer | Answer[]>, webhookSecret = 'plain') => {
    const fake = server(answers);
    const provider = createGitlabProvider({
      baseUrl: 'https://gl.example.org',
      token: 'tok-gitlab',
      webhookSecret,
      fetcher: fake.fetcher,
    });
    return { ...fake, provider };
  };

  test('merge request flow with a nested group', async () => {
    const { provider, calls } = make({
      [`POST ${project}/merge_requests`]: [201, mr],
      [`PUT ${project}/merge_requests/7`]: [200, mr],
      [`GET ${project}/merge_requests/7`]: [200, { ...mr, state: 'merged' }],
    });
    const pr = await provider.openPullRequest(nested, {
      head: 'werkbank/x',
      base: 'main',
      title: 'T',
      body: 'B',
    });
    expect(pr.url).toBe('https://gl.example.org/group/sub/demo/-/merge_requests/7');
    expect(pr.state).toBe('open');
    expect(calls[0]!.headers['PRIVATE-TOKEN']).toBe('tok-gitlab');
    expect(calls[0]!.body).toEqual({
      source_branch: 'werkbank/x',
      target_branch: 'main',
      title: 'T',
      description: 'B',
    });
    await provider.updatePullRequest(nested, 7, { body: 'C' });
    expect(calls[1]!.body).toEqual({ description: 'C' });
    expect((await provider.getPullRequest(nested, 7)).state).toBe('merged');
  });

  test('ignores the merge request of a fork', async () => {
    const query = 'state=opened&source_branch=werkbank%2Fx';
    const { provider } = make({
      [`GET ${project}/merge_requests?${query}`]: [200, [{ ...mr, source_project_id: 2 }]],
    });
    expect(await provider.findPullRequest(nested, 'werkbank/x')).toBeNull();
  });

  test('commit statuses become checks', async () => {
    const url = `GET ${project}/repository/commits/abc/statuses?per_page=100&page=1`;
    const status = (name: string, state: string, allow_failure = false) => ({
      name,
      status: state,
      allow_failure,
      target_url: null,
    });
    const { provider } = make({
      [url]: [
        200,
        [
          status('a', 'success'),
          status('b', 'failed'),
          status('c', 'failed', true),
          status('d', 'running'),
          status('e', 'manual', true),
        ],
      ],
    });
    expect((await provider.listChecks(nested, 'abc')).map((c) => c.state)).toEqual([
      'success',
      'failure',
      'success',
      'pending',
      'success',
    ]);
    expect(await provider.listChecks(nested, 'none')).toEqual([]);
  });

  test('issues', async () => {
    const issue = {
      iid: 1,
      title: 'I',
      description: null,
      state: 'closed',
      labels: ['a'],
      web_url: 'u',
    };
    const { provider, calls } = make({ [`PUT ${project}/issues/1`]: [200, issue] });
    expect(
      await provider.updateIssue(nested, 1, { state: 'closed', labels: ['a', 'b'] }),
    ).toMatchObject({ number: 1, state: 'closed', body: '' });
    expect(calls[0]!.body).toEqual({ labels: 'a,b', state_event: 'close' });
  });

  test('clone address carries the token only when asked', () => {
    const { provider } = make({});
    expect(provider.cloneUrl(nested)).toBe('https://gl.example.org/group/sub/demo.git');
    expect(provider.cloneUrl(nested, 'a/b')).toBe(
      'https://oauth2:a%2Fb@gl.example.org/group/sub/demo.git',
    );
  });

  const body = JSON.stringify({
    object_kind: 'merge_request',
    project: { path_with_namespace: 'group/sub/demo' },
    object_attributes: { iid: 7 },
  });

  test('secret token', () => {
    const { provider } = make({});
    expect(provider.verifyWebhook({ headers: { 'x-gitlab-token': 'plain' }, body })).toBe(true);
    expect(provider.verifyWebhook({ headers: { 'x-gitlab-token': 'other' }, body })).toBe(false);
    expect(provider.verifyWebhook({ headers: {}, body })).toBe(false);
    expect(provider.parseWebhook({ headers: {}, body })).toEqual([
      { type: 'pull_request', repo: nested, numbers: [7] },
    ]);
  });

  test('signing token, fresh deliveries only', () => {
    const token = `whsec_${Buffer.from('0123456789abcdef0123456789abcdef').toString('base64')}`;
    const { provider } = make({}, token);
    const deliver = (age: number, content = body) => {
      const timestamp = String(Math.floor(Date.now() / 1000) - age);
      return provider.verifyWebhook({
        headers: {
          'webhook-id': 'm1',
          'webhook-timestamp': timestamp,
          'webhook-signature': `v1,other ${signGitlabWebhook(token, 'm1', timestamp, body)}`,
          // The plain header must not be enough once signing is set up.
          'x-gitlab-token': token,
        },
        body: content,
      });
    };
    expect(deliver(0)).toBe(true);
    expect(deliver(3600)).toBe(false);
    expect(deliver(0, `${body} `)).toBe(false);
  });
});
