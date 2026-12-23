/** Gitea and GitLab connections: validation, check, token routing and webhooks. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeProvider, signGiteaWebhook } from '@runlane/providers';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { gitService, type GitService } from './service.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let service: GitService;

async function request(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  return app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
}

async function post(url: string, payload: object = {}) {
  const response = await request('POST', url, payload);
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.statusCode === 204 ? null : response.json();
}

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  service = gitService(app.ctx);
});
afterEach(() => app.close());

const gitea = {
  type: 'gitea',
  name: 'Gitea',
  secret: 'gitea-token-value',
  config: { base_url: 'https://git.example.org/' },
};

test('the server address is checked and a new one needs the token again', async () => {
  for (const base_url of ['http://git.example.org', 'https://a:b@git.example.org', undefined]) {
    const response = await request('POST', '/api/connections', { ...gitea, config: { base_url } });
    expect(response.json().error.code, base_url).toBe('connections.invalid_base_url');
  }
  const { connection } = await post('/api/connections', gitea);
  expect(connection.config.base_url).toBe('https://git.example.org');
  const url = `/api/connections/${connection.id}`;
  const moved = { config: { base_url: 'https://evil.example' } };
  const refused = await request('PATCH', url, moved);
  expect(refused.json().error.code).toBe('connections.base_url_needs_secret');
  const accepted = await request('PATCH', url, { ...moved, secret: 'another-token-value' });
  expect(accepted.statusCode).toBe(200);
});

describe('runs and pull requests', () => {
  async function setup() {
    const { connection } = await post('/api/connections', gitea);
    const github = await post('/api/connections', {
      type: 'github',
      name: 'GitHub',
      secret: 'github_pat_test_value',
    });
    await post('/api/projects', { slug: 'demo', name: 'Demo' });
    await post('/api/projects/demo/repos', { provider: 'gitea', owner: 'me', name: 'demo' });
    const repo = app.ctx.repos.projectRepos.list()[0]!;
    return { connection, github: github.connection, repo };
  }

  test('the token goes with the address of its own connection only', async () => {
    const { github, repo } = await setup();
    expect(service.runSecrets(repo, 'r')).toEqual({
      RUNLANE_GIT_TOKEN: 'gitea-token-value',
      RUNLANE_GIT_BASE_URL: 'https://git.example.org',
      // The names of the Werkbank era are sent as well, for older runners.
      WERKBANK_GIT_TOKEN: 'gitea-token-value',
      WERKBANK_GIT_BASE_URL: 'https://git.example.org',
    });
    // A GitHub token is never sent to a Gitea server, nor the other way round.
    expect(service.runSecrets({ ...repo, connection_id: github.id }, 'r')).toEqual({});
    expect(service.runSecrets({ ...repo, provider: 'gitlab' }, 'r')).toEqual({});
  });

  test('takes over a pull request of that server and follows its webhook', async () => {
    const { connection } = await setup();
    const provider = createFakeProvider();
    const seen: unknown[] = [];
    service.setProviderFactory((token, kind, baseUrl) => {
      seen.push([token, kind, baseUrl]);
      return provider;
    });
    const { columns } = (await request('GET', '/api/projects/demo')).json();
    const running = columns.find((c: { role: string }) => c.role === 'running').id;
    const { card } = await post('/api/projects/demo/cards', { column_id: running, title: 'X' });
    const stored = () => app.ctx.repos.cards.get(card.id)!;
    const result = (pr_url: string) => ({ summary: 's', pr_url });

    service.recordRunResult(card.id, 'r', result('https://evil.test/me/demo/pulls/1'));
    expect(stored().pr).toBeNull();
    const opened = await provider.openPullRequest(
      { owner: 'me', name: 'demo' },
      { head: 'runlane/x', base: 'main', title: 'X', body: '' },
    );
    const url = `https://git.example.org/me/demo/pulls/${opened.number}`;
    service.recordRunResult(card.id, 'r', result(url));
    expect(stored().pr).toMatchObject({ url, state: 'open' });

    const hook = await post(`/api/connections/${connection.id}/webhook`);
    const path = new URL(hook.url).pathname;
    expect(path).toMatch(/^\/api\/webhooks\/gitea\//);
    provider.merge(opened.number);
    const body = JSON.stringify({
      repository: { name: 'demo', owner: { login: 'me' } },
      pull_request: { number: opened.number },
    });
    const deliver = (signature: string, to = path) =>
      app.inject({
        method: 'POST',
        url: to,
        headers: {
          'content-type': 'application/json',
          'x-gitea-event': 'pull_request',
          'x-gitea-signature': signature,
        },
        payload: body,
      });
    expect((await deliver('wrong')).statusCode).toBe(401);
    // The secret of a Gitea hook does not work under another provider's address.
    expect((await deliver('x', path.replace('gitea', 'github'))).statusCode).toBe(404);
    expect((await deliver(signGiteaWebhook(hook.secret, body))).statusCode).toBe(202);
    await expect.poll(() => stored().pr?.state).toBe('merged');
    expect(seen).toEqual([['gitea-token-value', 'gitea', 'https://git.example.org']]);
  });

  test("takes GitLab's signing token instead of a generated secret", async () => {
    const { connection } = await post('/api/connections', {
      ...gitea,
      type: 'gitlab',
      name: 'GitLab',
    });
    const signing_token = `whsec_${Buffer.from('k'.repeat(32)).toString('base64')}`;
    const hook = await post(`/api/connections/${connection.id}/webhook`, { signing_token });
    expect(hook.secret).toBe(signing_token);
    expect(new URL(hook.url).pathname).toMatch(/^\/api\/webhooks\/gitlab\//);
  });
});
