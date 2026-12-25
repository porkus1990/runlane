/** Error paths and optional fields of the Gitea and GitLab adapters, against a fake fetch. */
import { describe, expect, test } from 'vitest';
import { createGiteaProvider, parseGiteaWebhook, signGiteaWebhook } from './gitea.ts';
import { createGitlabProvider, parseGitlabWebhook, signGitlabWebhook } from './gitlab.ts';
import { createHostedProvider } from './hosted.ts';

interface Call {
  method: string;
  url: string;
  body: unknown;
}
type Answer = [status: number, body?: unknown, headers?: Record<string, string>];

/** Answers by `METHOD url`; anything not listed is a 404. */
function server(answers: Record<string, Answer>) {
  const calls: Call[] = [];
  const fetcher = (async (input: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    calls.push({
      method,
      url: input,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    const [status, body, headers] = answers[`${method} ${input}`] ?? [404, { message: 'no' }];
    return new Response(status === 204 ? null : JSON.stringify(body ?? {}), {
      status,
      headers: headers ?? {},
    });
  }) as typeof fetch;
  return { calls, fetcher };
}

const b64 = (text: string) => Buffer.from(text).toString('base64');
const repo = { owner: 'me', name: 'demo' };

describe('gitlab', () => {
  const api = 'https://gl.example.org/api/v4';
  const project = `${api}/projects/me%2Fdemo`;
  const rawProject = {
    path: 'demo',
    path_with_namespace: 'me/demo',
    description: null,
    default_branch: null,
    http_url_to_repo: 'https://gl.example.org/me/demo.git',
    web_url: 'https://gl.example.org/me/demo',
    last_activity_at: null,
  };
  const mr = {
    iid: 7,
    state: 'closed',
    title: 'T',
    source_branch: 'x',
    target_branch: 'main',
    sha: null,
    source_project_id: 1,
    target_project_id: 1,
  };
  const make = (answers: Record<string, Answer>, webhookSecret?: string) => {
    const fake = server(answers);
    const provider = createGitlabProvider({
      baseUrl: 'https://gl.example.org',
      token: 't',
      ...(webhookSecret ? { webhookSecret } : {}),
      fetcher: fake.fetcher,
    });
    return { ...fake, provider };
  };

  test('fills the gaps of a sparse project and filters archived ones by owner', async () => {
    const list = `GET ${api}/projects?membership=true&order_by=last_activity_at&per_page=100&page=1`;
    const { provider } = make({
      [list]: [
        200,
        [
          rawProject,
          {
            ...rawProject,
            path: 'old',
            path_with_namespace: 'me/old',
            archived: true,
            visibility: 'public',
            description: 'Alt',
          },
          { ...rawProject, path: 'other', path_with_namespace: 'team/other' },
        ],
      ],
    });
    expect(await provider.listRepos({ owner: 'ME' })).toEqual([
      expect.objectContaining({
        name: 'demo',
        description: '',
        private: true,
        archived: false,
        default_branch: 'main',
      }),
    ]);
    const all = await provider.listRepos({ includeArchived: true });
    expect(all.map((r) => r.name)).toEqual(['demo', 'old', 'other']);
    expect(all[1]).toMatchObject({ private: false, archived: true, description: 'Alt' });
    expect(await provider.listRepos()).toHaveLength(2);
  });

  test('creates a repository in a namespace or for the token user', async () => {
    const { provider, calls } = make({
      [`GET ${api}/namespaces/group%2Fsub`]: [200, { id: 42 }],
      [`POST ${api}/projects`]: [201, rawProject],
    });
    await provider.createRepo({ name: 'demo', private: true, owner: 'group/sub' });
    expect(calls[1]!.body).toEqual({
      name: 'demo',
      path: 'demo',
      visibility: 'private',
      description: '',
      namespace_id: 42,
    });
    await provider.createRepo({ name: 'demo', private: false, description: 'D' });
    expect(calls[2]!.body).toEqual({
      name: 'demo',
      path: 'demo',
      visibility: 'public',
      description: 'D',
    });
  });

  test('refuses templates without asking the server', async () => {
    const { provider, calls } = make({});
    await expect(
      provider.createRepo({ name: 'demo', private: true, template: repo }),
    ).rejects.toMatchObject({ code: 'unsupported' });
    expect(calls).toHaveLength(0);
  });

  test('lists issues by state in the terms of GitLab', async () => {
    const issue = {
      iid: 2,
      title: 'I',
      description: 'B',
      state: 'opened',
      labels: [],
      web_url: 'u',
    };
    const { provider, calls } = make({
      [`GET ${project}/issues?state=opened&per_page=100&page=1`]: [200, [issue]],
      [`GET ${project}/issues?state=closed&per_page=100&page=1`]: [200, []],
      [`GET ${project}/issues?per_page=100&page=1`]: [200, []],
    });
    expect(await provider.listIssues(repo)).toEqual([
      { number: 2, title: 'I', body: 'B', state: 'open', labels: [], url: 'u' },
    ]);
    expect(await provider.listIssues(repo, { state: 'closed' })).toEqual([]);
    expect(await provider.listIssues(repo, { state: 'all' })).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  test('reads the readme, and nothing if there is none or it is not readable', async () => {
    const tree = `GET ${project}/repository/tree?per_page=100`;
    const { provider } = make({
      [tree]: [
        200,
        [
          { name: 'readme', type: 'tree' },
          { name: 'README.md', type: 'blob' },
        ],
      ],
      [`GET ${project}/repository/files/README.md?ref=HEAD`]: [
        200,
        { encoding: 'base64', content: b64('# Hallo') },
      ],
      [`GET ${project}/repository/files/a.txt?ref=HEAD`]: [200, { encoding: 'text' }],
      [`GET ${project}/repository/files/b.txt?ref=HEAD`]: [200, { encoding: 'base64' }],
    });
    expect(await provider.getReadme(repo)).toBe('# Hallo');
    expect(await provider.getFile(repo, 'a.txt')).toBeNull();
    expect(await provider.getFile(repo, 'b.txt')).toBeNull();
    expect(await provider.getFile(repo, 'missing.txt')).toBeNull();
    expect(await provider.getFile(repo, '')).toBeNull();
    expect(await make({ [tree]: [200, []] }).provider.getReadme(repo)).toBeNull();
    // An empty repository has no tree.
    expect(await make({}).provider.getReadme(repo)).toBeNull();
  });

  test('a conflict without an existing merge request is reported', async () => {
    const query = 'state=opened&source_branch=x';
    const { provider } = make({
      [`POST ${project}/merge_requests`]: [409, { message: ['already exists'] }],
      [`GET ${project}/merge_requests?${query}`]: [200, []],
    });
    const pr = { head: 'x', base: 'main', title: 'T', body: '' };
    await expect(provider.openPullRequest(repo, pr)).rejects.toMatchObject({ status: 409 });
  });

  test('takes the existing merge request after a conflict', async () => {
    const query = 'state=opened&source_branch=x';
    const { provider } = make({
      [`POST ${project}/merge_requests`]: [409],
      [`GET ${project}/merge_requests?${query}`]: [200, [mr]],
    });
    const pr = { head: 'x', base: 'main', title: 'T', body: '' };
    expect(await provider.openPullRequest(repo, pr)).toMatchObject({
      number: 7,
      state: 'closed',
      head_sha: '',
    });
  });

  test.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [422, 'rejected'],
  ])('a %i answer to a new merge request is %s', async (status, code) => {
    const { provider, calls } = make({ [`POST ${project}/merge_requests`]: [status] });
    const pr = { head: 'x', base: 'main', title: 'T', body: '' };
    await expect(provider.openPullRequest(repo, pr)).rejects.toMatchObject({ code, status });
    expect(calls).toHaveLength(1);
  });

  test('a new title only changes the title', async () => {
    const { provider, calls } = make({ [`PUT ${project}/merge_requests/7`]: [200, mr] });
    await provider.updatePullRequest(repo, 7, { title: 'Neu' });
    expect(calls[0]!.body).toEqual({ title: 'Neu' });
  });

  test('checks are empty without a ref or without permission, other errors surface', async () => {
    const url = `GET ${project}/repository/commits/abc/statuses?per_page=100&page=1`;
    const none = make({});
    expect(await none.provider.listChecks(repo, '')).toEqual([]);
    expect(none.calls).toHaveLength(0);
    expect(await make({ [url]: [403] }).provider.listChecks(repo, 'abc')).toEqual([]);
    await expect(make({ [url]: [401] }).provider.listChecks(repo, 'abc')).rejects.toMatchObject({
      code: 'unauthorized',
    });
    const jobs = [
      { name: 'skip', status: 'skipped', target_url: 'https://ci.example.org/1' },
      { name: 'cancel', status: 'canceled', target_url: '' },
      { name: 'manual', status: 'manual', target_url: null },
    ];
    expect(await make({ [url]: [200, jobs] }).provider.listChecks(repo, 'abc')).toEqual([
      { name: 'skip', state: 'success', url: 'https://ci.example.org/1' },
      { name: 'cancel', state: 'failure', url: null },
      { name: 'manual', state: 'pending', url: null },
    ]);
  });

  test('creates, reopens and comments issues', async () => {
    const issue = {
      iid: 3,
      title: 'I',
      description: 'B',
      state: 'opened',
      labels: [],
      web_url: 'u',
    };
    const { provider, calls } = make({
      [`POST ${project}/issues`]: [201, issue],
      [`PUT ${project}/issues/3`]: [200, issue],
      [`POST ${project}/issues/3/notes`]: [201, {}],
    });
    await provider.createIssue(repo, { title: 'I', body: 'B' });
    await provider.updateIssue(repo, 3, { state: 'open' });
    await provider.updateIssue(repo, 3, { title: 'J' });
    await provider.commentIssue(repo, 3, 'Fertig');
    expect(calls.map((c) => c.body)).toEqual([
      { title: 'I', description: 'B' },
      { state_event: 'reopen' },
      { title: 'J' },
      { body: 'Fertig' },
    ]);
  });

  test('without a webhook secret no delivery is accepted', () => {
    const { provider } = make({});
    expect(provider.verifyWebhook({ headers: { 'x-gitlab-token': '' }, body: '{}' })).toBe(false);
  });

  test('a signed delivery needs an id and a readable timestamp', () => {
    const secret = `whsec_${b64('0123456789abcdef')}`;
    const { provider } = make({}, secret);
    const now = String(Math.floor(Date.now() / 1000));
    const signature = signGitlabWebhook(secret, '', now, '{}');
    expect(
      provider.verifyWebhook({
        headers: { 'webhook-timestamp': now, 'webhook-signature': signature },
        body: '{}',
      }),
    ).toBe(false);
    expect(
      provider.verifyWebhook({
        headers: {
          'webhook-id': 'a',
          'webhook-timestamp': 'gestern',
          'webhook-signature': signGitlabWebhook(secret, 'a', 'gestern', '{}'),
        },
        body: '{}',
      }),
    ).toBe(false);
  });

  test('the clone address has no credentials without a token', () => {
    expect(new URL(make({}).provider.cloneUrl(repo)).username).toBe('');
  });

  test.each([
    ['not json', []],
    ['null', []],
    ['{}', []],
    ['{"project":{"path_with_namespace":"flat"}}', []],
    ['{"project":{"path_with_namespace":"/x"}}', []],
    ['{"object_kind":"push","project":{"path_with_namespace":"me/demo"}}', []],
    [
      '{"object_kind":"pipeline","project":{"path_with_namespace":"me/demo"},"merge_request":{"iid":4}}',
      [{ type: 'checks', repo, numbers: [4] }],
    ],
    [
      '{"object_kind":"pipeline","project":{"path_with_namespace":"me/demo"},"merge_request":null}',
      [{ type: 'checks', repo, numbers: [] }],
    ],
    [
      '{"object_kind":"merge_request","project":{"path_with_namespace":"me/demo"}}',
      [{ type: 'pull_request', repo, numbers: [] }],
    ],
  ])('reads the delivery %s', (body, events) => {
    expect(parseGitlabWebhook({ headers: {}, body })).toEqual(events);
  });
});

describe('gitea', () => {
  const api = 'https://git.example.org/api/v1';
  const base = `${api}/repos/me/demo`;
  const rawRepo = {
    name: 'demo',
    full_name: 'me/demo',
    owner: { login: 'me' },
    description: null,
    private: true,
    archived: false,
    default_branch: 'main',
    clone_url: 'c',
    html_url: 'h',
    language: '',
    updated_at: null,
  };
  const rawIssue = {
    number: 1,
    title: 'I',
    body: null,
    state: 'open',
    labels: null,
    html_url: 'u',
  };
  const make = (answers: Record<string, Answer>, webhookSecret?: string) => {
    const fake = server(answers);
    const provider = createGiteaProvider({
      baseUrl: 'https://git.example.org',
      token: 't',
      ...(webhookSecret ? { webhookSecret } : {}),
      fetcher: fake.fetcher,
    });
    return { ...fake, provider };
  };

  test('hides archived repositories unless asked for, matching the owner loosely', async () => {
    const { provider } = make({
      [`GET ${api}/user/repos?limit=50&page=1`]: [
        200,
        [rawRepo, { ...rawRepo, name: 'old', archived: true, language: 'Go' }],
      ],
    });
    expect(await provider.listRepos({ owner: 'Me' })).toEqual([
      expect.objectContaining({ name: 'demo', description: '', language: null }),
    ]);
    expect(await provider.listRepos({ includeArchived: true })).toHaveLength(2);
    expect(await provider.listRepos({ owner: 'team' })).toEqual([]);
  });

  test('creates below an organisation only if the owner is not the user', async () => {
    const { provider, calls } = make({
      [`GET ${api}/user`]: [200, { login: 'me' }],
      [`POST ${api}/user/repos`]: [201, rawRepo],
      [`POST ${api}/orgs/team/repos`]: [201, rawRepo],
    });
    await provider.createRepo({ name: 'demo', private: true, owner: 'ME' });
    await provider.createRepo({ name: 'demo', private: true, owner: 'team' });
    await provider.createRepo({ name: 'demo', private: false, description: 'D' });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual([
      `${api}/user/repos`,
      `${api}/orgs/team/repos`,
      `${api}/user/repos`,
    ]);
    expect(calls.at(-1)!.body).toEqual({ name: 'demo', private: false, description: 'D' });
  });

  test('generates from a template for the user or the named owner', async () => {
    const template = { owner: 'me', name: 'tpl' };
    const { provider, calls } = make({
      [`GET ${api}/user`]: [200, { login: 'me' }],
      [`POST ${api}/repos/me/tpl/generate`]: [201, rawRepo],
    });
    await provider.createRepo({ name: 'demo', private: true, template });
    await provider.createRepo({ name: 'demo', private: true, template, owner: 'team' });
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts.map((c) => (c.body as { owner: string }).owner)).toEqual(['me', 'team']);
    expect(posts[0]!.body).toMatchObject({ git_content: true });
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(1);
  });

  test('lists issues without labels or text', async () => {
    const { provider } = make({
      [`GET ${base}/issues?type=issues&state=open&limit=50&page=1`]: [200, [rawIssue]],
    });
    expect(await provider.listIssues(repo)).toEqual([
      { number: 1, title: 'I', body: '', state: 'open', labels: [], url: 'u' },
    ]);
  });

  test('reads the readme and ignores what is not base64 text', async () => {
    const root = `GET ${base}/contents`;
    const { provider } = make({
      [root]: [
        200,
        [
          { name: 'readme', type: 'dir' },
          { name: 'Readme.txt', type: 'file' },
        ],
      ],
      [`GET ${base}/contents/Readme.txt`]: [200, { encoding: 'base64', content: b64('Text') }],
      [`GET ${base}/contents/d/a%20b`]: [200, { encoding: 'none' }],
      [`GET ${base}/contents/x`]: [200, { encoding: 'base64' }],
    });
    expect(await provider.getReadme(repo)).toBe('Text');
    expect(await provider.getFile(repo, 'd/a b')).toBeNull();
    expect(await provider.getFile(repo, 'x')).toBeNull();
    expect(await provider.getFile(repo, '/')).toBeNull();
    expect(await make({ [root]: [200, []] }).provider.getReadme(repo)).toBeNull();
    expect(await make({}).provider.getReadme(repo)).toBeNull();
  });

  test('a conflict without a matching pull request is reported', async () => {
    const pr = { head: 'x', base: 'main', title: 'T', body: '' };
    const fromFork = {
      number: 1,
      state: 'open',
      title: 'T',
      head: { ref: 'x', sha: 's', repo: null },
      base: { ref: 'main' },
    };
    const { provider } = make({
      [`POST ${base}/pulls`]: [409],
      [`GET ${base}/pulls?state=open&limit=50&page=1`]: [200, [fromFork]],
    });
    await expect(provider.openPullRequest(repo, pr)).rejects.toMatchObject({ status: 409 });
    await expect(
      make({ [`POST ${base}/pulls`]: [403] }).provider.openPullRequest(repo, pr),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  test('sends a pull request change as given', async () => {
    const raw = {
      number: 4,
      state: 'closed',
      title: 'N',
      head: { ref: 'x', sha: 's' },
      base: { ref: 'main' },
    };
    const { provider, calls } = make({ [`PATCH ${base}/pulls/4`]: [200, raw] });
    expect(await provider.updatePullRequest(repo, 4, { title: 'N' })).toMatchObject({
      state: 'closed',
    });
    expect(calls[0]!.body).toEqual({ title: 'N' });
  });

  test('has no checks for an unknown commit or an empty status list', async () => {
    expect(await make({}).provider.listChecks(repo, 'abc')).toEqual([]);
    const url = `GET ${base}/commits/abc/status?limit=50`;
    expect(
      await make({ [url]: [200, { statuses: null }] }).provider.listChecks(repo, 'abc'),
    ).toEqual([]);
    const skipped = [
      { context: 'a', status: 'skipped', target_url: null },
      { context: 'b', status: 'warning', target_url: null },
    ];
    const checks = await make({ [url]: [200, { statuses: skipped }] }).provider.listChecks(
      repo,
      'abc',
    );
    expect(checks.map((c) => c.state)).toEqual(['success', 'success']);
  });

  test('creates missing labels and reuses known ones', async () => {
    const { provider, calls } = make({
      [`GET ${base}/labels?limit=50&page=1`]: [200, [{ id: 1, name: 'bug' }]],
      [`POST ${base}/labels`]: [201, { id: 2, name: 'neu' }],
      [`POST ${base}/issues`]: [201, rawIssue],
      [`PUT ${base}/issues/1/labels`]: [200, []],
      [`PATCH ${base}/issues/1`]: [200, rawIssue],
      [`POST ${base}/issues/1/comments`]: [201, {}],
    });
    await provider.createIssue(repo, { title: 'I', labels: ['bug', 'neu'] });
    expect(calls.at(-1)!.body).toEqual({ title: 'I', labels: [1, 2] });
    await provider.updateIssue(repo, 1, { labels: [], state: 'closed' });
    expect(calls.slice(-2).map((c) => c.body)).toEqual([{ labels: [] }, { state: 'closed' }]);
    const before = calls.length;
    await provider.updateIssue(repo, 1, { title: 'J' });
    await provider.createIssue(repo, { title: 'ohne' });
    expect(calls.slice(before).map((c) => c.body)).toEqual([{ title: 'J' }, { title: 'ohne' }]);
    await provider.commentIssue(repo, 1, 'ok');
    expect(calls.at(-1)!.body).toEqual({ body: 'ok' });
  });

  test('without a secret or a signature no delivery is accepted', () => {
    const body = '{}';
    expect(make({}).provider.verifyWebhook({ headers: {}, body })).toBe(false);
    expect(make({}, 's').provider.verifyWebhook({ headers: {}, body })).toBe(false);
    expect(
      make({}, 's').provider.verifyWebhook({
        headers: { 'x-gitea-signature': [signGiteaWebhook('s', body)] },
        body,
      }),
    ).toBe(true);
  });

  test('clones with the token only when given', () => {
    const { provider } = make({});
    expect(provider.cloneUrl(repo)).toBe('https://git.example.org/me/demo.git');
    expect(provider.cloneUrl(repo, 'tk')).toBe(
      'https://x-access-token:tk@git.example.org/me/demo.git',
    );
  });

  const payload = JSON.stringify({ repository: { name: 'demo', owner: { username: 'me' } } });
  test.each([
    ['status', payload, [{ type: 'checks', repo, numbers: [] }]],
    ['pull_request_sync', payload, [{ type: 'pull_request', repo, numbers: [] }]],
    ['push', payload, []],
    ['status', 'kaputt', []],
    ['status', 'null', []],
    ['status', '{"repository":{"name":"demo"}}', []],
    ['status', '{"repository":{"owner":{"login":"me"}}}', []],
  ])('reads a %s delivery %s', (event, body, events) => {
    expect(parseGiteaWebhook({ headers: { 'x-forgejo-event': event }, body })).toEqual(events);
  });

  test('a delivery without an event header is ignored', () => {
    expect(parseGiteaWebhook({ headers: {}, body: payload })).toEqual([]);
  });

  test('the hosted factory passes address and secret on', () => {
    const provider = createHostedProvider('gitlab', {
      token: 't',
      baseUrl: 'https://gl.example.org',
      webhookSecret: 's',
    });
    expect(provider.id).toBe('gitlab');
    expect(provider.verifyWebhook({ headers: { 'x-gitlab-token': 's' }, body: '' })).toBe(true);
  });
});
