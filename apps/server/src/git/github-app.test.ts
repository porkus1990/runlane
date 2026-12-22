import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createGithubProvider } from '@werkbank/providers';
import { createFakeExecutor, createPublishStep, type RunnerAgent } from '@werkbank/runner-core';
import { createSandbox, git, type Sandbox } from '@werkbank/runner-core/testing/git';
import { startEmbeddedRunner } from '../runners/embedded.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';

let app: FastifyInstance;
let runner: RunnerAgent | undefined;
let box: Sandbox;
let cookie: Record<string, string>;
let mint: { repository_ids?: number[]; permissions: Record<string, string> }[];
let open: { title: string; body: string; head: string } | null;
let comments: string[];
let remoteAllowed: boolean;
let duringPull: (() => Promise<void>) | undefined;
const permissions = {
  metadata: 'read',
  contents: 'write',
  pull_requests: 'write',
  issues: 'write',
  checks: 'read',
  statuses: 'read',
};
const sha = 'a'.repeat(40);
const url = 'https://github.com/testorg/allowed/pull/3';
const repository = (id: number, name: string) => ({
  id,
  name,
  owner: { login: 'testorg' },
  private: true,
  archived: false,
  default_branch: 'main',
});
const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs1', format: 'pem' })
  .toString();

beforeEach(async () => {
  box = createSandbox();
  mint = [];
  open = null;
  comments = [];
  remoteAllowed = true;
  duringPull = undefined;
  const fetcher: typeof fetch = async (input, init) => {
    const { origin, pathname } = new URL(String(input));
    const method = init?.method ?? 'GET';
    const token = new Headers(init?.headers).get('Authorization') ?? '';
    if (origin !== 'https://api.github.com') throw new Error('Unmocked host');
    if (pathname === '/app/installations/80') {
      expect(token.split('.')).toHaveLength(3);
      return Response.json({
        id: 80,
        app_id: 7,
        app_slug: 'runlane-pilot',
        account: { login: 'testorg' },
        permissions,
        suspended_at: null,
      });
    }
    if (pathname === '/app/installations/80/access_tokens') {
      const grant = JSON.parse(String(init?.body)) as (typeof mint)[number];
      mint.push(grant);
      if (!grant.repository_ids) return Response.json({ token: 'catalog-credential' });
      expect(grant.repository_ids).toEqual([11]);
      if (!remoteAllowed) return new Response(null, { status: 422 });
      return Response.json({ token: `scoped-credential-${mint.length}` });
    }
    if (pathname === '/installation/repositories') {
      expect(token).toBe('Bearer catalog-credential');
      return Response.json({ repositories: [repository(11, 'allowed'), repository(12, 'denied')] });
    }
    expect(token).toMatch(/^Bearer scoped-credential-/);
    expect(pathname.startsWith('/repos/testorg/allowed/')).toBe(true);
    if (pathname.endsWith('/issues'))
      return Response.json([
        {
          number: 2,
          title: 'Pilot issue',
          body: 'Implement this.',
          state: 'open',
          labels: [],
          html_url: 'https://github.com/testorg/allowed/issues/2',
        },
      ]);
    const pr = () => ({
      number: 3,
      html_url: url,
      state: 'open',
      title: open?.title,
      base: { ref: 'main' },
      head: { ref: open?.head, sha },
    });
    if (pathname.endsWith('/pulls')) {
      if (method === 'POST') {
        open = JSON.parse(String(init?.body));
        return Response.json(pr(), { status: 201 });
      }
      return Response.json(open ? [pr()] : []);
    }
    if (pathname.endsWith('/pulls/3')) {
      await duringPull?.();
      return Response.json(pr());
    }
    if (pathname.endsWith('/files')) return Response.json([]);
    if (pathname.endsWith('/check-runs'))
      return Response.json({
        check_runs: [{ name: 'CI', status: 'completed', conclusion: 'success', html_url: null }],
      });
    if (pathname.endsWith('/status')) return Response.json({ statuses: [] });
    if (pathname.endsWith('/issues/3/comments')) {
      comments.push(JSON.parse(String(init?.body)).body);
      return Response.json({
        id: 42,
        user: { login: 'runlane-pilot[bot]' },
        created_at: new Date().toISOString(),
      });
    }
    throw new Error('Unmocked path');
  };
  app = await createTestApp({ WERKBANK_DATA: join(box.root, 'server') }, undefined, fetcher);
  await app.listen({ port: 0, host: '127.0.0.1' });
  cookie = await loginOwner(app);
  runner = await startEmbeddedRunner(app, {
    executors: [
      createFakeExecutor({
        steps: [{ write: 'feature.txt', content: 'Pilot' }, { env: 'WERKBANK_GIT_GRANT' }],
      }),
    ],
    afterRun: createPublishStep({
      providerFor: (_repo, token) => createGithubProvider({ token, fetcher }),
    }),
    log: () => {},
  });
}, 30_000);
afterEach(async () => {
  await runner?.stop();
  await app?.close();
  box?.remove();
}, 30_000);

async function send(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  payload?: object,
  status = 200,
) {
  const response = await app.inject({
    method,
    url,
    cookies: cookie,
    ...(payload ? { payload } : {}),
  });
  expect(response.statusCode, response.body).toBe(status);
  return response;
}

async function installed() {
  const installation = (
    await send(
      'POST',
      '/api/github-apps',
      { app_id: 7, installation_id: 80, private_key: privateKey },
      201,
    )
  ).json().installation;
  const project = (
    await send('POST', '/api/projects', { slug: 'pilot', name: 'Pilot' }, 201)
  ).json().project;
  const toggle = (allowed: boolean) =>
    send('PUT', `/api/github-apps/${installation.id}/repositories`, { repository_id: 11, allowed });
  await toggle(true);
  await send(
    'POST',
    `/api/github-apps/${installation.id}/bind`,
    { repository_id: 12, project_id: project.id },
    403,
  );
  const { repo } = (
    await send('POST', `/api/github-apps/${installation.id}/bind`, {
      repository_id: 11,
      project_id: project.id,
    })
  ).json();
  app.ctx.repos.projectRepos.update(repo.id, { local_path: box.remote });
  const { card } = (
    await send(
      'POST',
      `/api/github-apps/${installation.id}/issues`,
      { repository_id: 11, project_id: project.id, issue_number: 2 },
      201,
    )
  ).json();
  return { installation, project, card, toggle };
}

test('allowed issue through an actual runner, scoped publish, CI and owner feedback, then repository revocation', async () => {
  const { installation, card, project, toggle } = await installed();
  const { card: repeated } = (
    await send('POST', `/api/github-apps/${installation.id}/issues`, {
      repository_id: 11,
      project_id: project.id,
      issue_number: 2,
    })
  ).json();
  expect(repeated.id).toBe(card.id);
  expect(app.ctx.repos.runs.listByCard(card.id)).toHaveLength(0);
  expect((await send('GET', '/api/connections')).body).not.toContain('PRIVATE KEY');
  await send('PATCH', `/api/connections/${installation.id}`, { config: {} }, 403);
  await send('PATCH', `/api/cards/${card.id}`, { agent_config: { executor: 'fake' } });
  await send('POST', `/api/cards/${card.id}/runs`, {}, 201);
  await expect
    .poll(
      () => {
        const run = app.ctx.repos.runs.listByCard(card.id)[0];
        if (run?.status === 'failed') {
          throw new Error(JSON.stringify(app.ctx.repos.runEvents.listByRun(run.id)));
        }
        return app.ctx.repos.cards.get(card.id)?.pr?.url;
      },
      { timeout: 15_000 },
    )
    .toBe(url);
  const run = app.ctx.repos.runs.listByCard(card.id)[0]!;
  expect(run.status).toBe('succeeded');
  expect(git(box.remote, 'show', `${run.branch}:feature.txt`)).toBe('Pilot');
  expect(open?.body).toContain('Refs #2');
  expect(mint).toContainEqual({
    repository_ids: [11],
    permissions: { metadata: 'read', contents: 'write' },
  });
  expect(mint).toContainEqual({
    repository_ids: [11],
    permissions: { metadata: 'read', contents: 'read', pull_requests: 'write' },
  });
  expect(mint).toContainEqual({
    repository_ids: [11],
    permissions: { metadata: 'read', contents: 'read' },
  });
  const report = (await send('GET', `/api/cards/${card.id}/pull-request/review`)).json();
  expect(report.checks).toBe('success');
  await send(
    'POST',
    `/api/cards/${card.id}/pull-request/review`,
    { url, sha, body: 'CI reviewed' },
    204,
  );
  expect(comments).toEqual(['CI reviewed']);
  const before = mint.length;
  await toggle(false);
  expect(
    (await send('GET', `/api/cards/${card.id}/pull-request/review`, undefined, 403)).json().error
      .code,
  ).toBe('github-app.revoked');
  expect((await send('POST', `/api/cards/${card.id}/runs`, {}, 403)).json().error.code).toBe(
    'github-app.revoked',
  );
  expect(mint).toHaveLength(before);
  await toggle(true);
  duringPull = async () => {
    duringPull = undefined;
    await toggle(false);
  };
  expect(
    (
      await send(
        'POST',
        `/api/cards/${card.id}/pull-request/review`,
        { url, sha, body: 'Revoked during check' },
        403,
      )
    ).json().error.code,
  ).toBe('github-app.revoked');
  expect(comments).toEqual(['CI reviewed']);
  await toggle(true);
  remoteAllowed = false;
  expect(
    (await send('GET', `/api/cards/${card.id}/pull-request/review`, undefined, 403)).json().error
      .code,
  ).toBe('github-app.revoked');
}, 35_000);

test('removing the repository after runner checkout blocks its next push and leaves no PR', async () => {
  const { card, toggle } = await installed();
  await runner?.stop();
  const publish = createPublishStep({
    providerFor: (_repo, token) => createGithubProvider({ token, fetcher: app.ctx.fetcher }),
  });
  runner = await startEmbeddedRunner(app, {
    executors: [createFakeExecutor({ steps: [{ write: 'feature.txt', content: 'Pilot' }] })],
    afterRun: async (input) => {
      await toggle(false);
      return publish(input);
    },
    log: () => {},
  });
  await send('PATCH', `/api/cards/${card.id}`, { agent_config: { executor: 'fake' } });
  await send('POST', `/api/cards/${card.id}/runs`, {}, 201);
  await expect
    .poll(() => app.ctx.repos.runs.listByCard(card.id)[0]?.status, { timeout: 15_000 })
    .toBe('failed');
  const run = app.ctx.repos.runs.listByCard(card.id)[0]!;
  expect(run.exit_reason).toBe('publish_failed');
  expect(
    app.ctx.repos.runEvents
      .listByRun(run.id)
      .some((event) => JSON.stringify(event.payload).includes('GitHub-App-Zugriff verweigert')),
  ).toBe(true);
  expect(open).toBeNull();
  expect(git(box.remote, 'branch', '--list')).toBe('* main');
}, 35_000);
