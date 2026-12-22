import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createTestApp, loginOwner } from '../testing/app.ts';

const fixture = {
  organization: 'example-fixture',
  project: { id: 'db55d321-1093-45a4-891a-740b17936557', name: 'No Customer Data' },
  repository: '8b442d39-68c5-4579-8e57-e5491e2d715d',
  commit: 'a'.repeat(40),
  branch: 'refs/heads/topic',
  target: 'refs/heads/main',
  policy: { id: 8, isEnabled: true, isBlocking: true },
};
const tokens = {
  work_items: 'A'.repeat(84),
  repos: 'B'.repeat(84),
  pipelines: 'C'.repeat(84),
  comments: 'D'.repeat(84),
};
let app: FastifyInstance;
let dir: string;
let cookies: Record<string, string>;
let project: string;
let calls: string[];
let outcome: string;
let policy: string;
let itemProject: string;
let returnedCommit: string;
let readStatus: number;
let canComment: boolean;
let loseReceipt: boolean;
let paginated: boolean;
let linkedWorkItem: boolean;
let rememberedComment: string;
let ordinal = 0;
const list = (value: unknown[], headers = {}) =>
  Response.json({ count: value.length, value }, { headers });
function verifyCredential(init: RequestInit | undefined, ...accepted: (keyof typeof tokens)[]) {
  const credential = new Headers(init?.headers).get('authorization');
  expect(
    accepted.map((key) => 'Basic ' + Buffer.from(':' + tokens[key]).toString('base64')),
  ).toContain(credential);
}
const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const path = url.pathname.toLowerCase();
  expect(url.origin).toBe('https://dev.azure.com');
  expect(decodeURIComponent(path)).toContain('/example-fixture/no customer data/');
  expect(init?.redirect).toBe('error');
  calls.push(init?.method + ' ' + path);
  if (path.endsWith('/comments')) {
    verifyCredential(init, 'comments');
    expect(init?.method).toBe('POST');
    if (!canComment) return new Response('private response', { status: 403 });
    rememberedComment = JSON.parse(String(init?.body)).text;
    if (loseReceipt) throw new Error('dropped receipt');
    return Response.json({ id: 4, workItemId: 42 });
  }
  expect(init?.method).toBe('GET');
  if (path.endsWith('/wit/workitems/42')) {
    verifyCredential(init, 'work_items', 'comments');
    if (readStatus)
      return new Response('private response', {
        status: readStatus,
        headers: { 'Retry-After': '8' },
      });
    return Response.json({
      id: 42,
      rev: 1,
      fields: {
        'System.Title': 'Example work item',
        'System.State': 'New',
        'System.TeamProject': itemProject,
      },
    });
  }
  if (path.endsWith('/pullrequests/7')) {
    verifyCredential(init, 'repos');
    return Response.json({
      pullRequestId: 7,
      repository: { id: fixture.repository, project: fixture.project },
      status: 'active',
      isDraft: false,
      sourceRefName: fixture.branch,
      targetRefName: fixture.target,
      lastMergeSourceCommit: { commitId: fixture.commit },
    });
  }
  if (path.endsWith('/git/policy/configurations')) {
    verifyCredential(init, 'repos');
    expect(url.searchParams.get('refName')).toBe(fixture.target);
    return list([fixture.policy], paginated ? { 'x-ms-continuationtoken': 'next' } : {});
  }
  if (path.endsWith('/policy/evaluations')) {
    verifyCredential(init, 'repos');
    const artifactId = 'vstfs:///CodeReview/CodeReviewId/' + fixture.project.id + '/7';
    expect(url.searchParams.get('artifactId')).toBe(artifactId);
    return list(
      policy === 'missing' ? [] : [{ artifactId, configuration: fixture.policy, status: policy }],
    );
  }
  if (path.endsWith('/pullrequests/7/workitems')) {
    verifyCredential(init, 'repos');
    return list(linkedWorkItem ? [{ id: '42' }] : []);
  }
  if (path.endsWith('/build/builds/9')) {
    verifyCredential(init, 'pipelines');
    return Response.json({
      id: 9,
      project: fixture.project,
      repository: { id: fixture.repository, type: 'TfsGit' },
      sourceBranch: fixture.branch,
      sourceVersion: returnedCommit,
      status: 'completed',
      result: outcome,
    });
  }
  throw new Error('Unexpected mocked route');
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'runlane-azure-'));
  app = await createTestApp({ WERKBANK_DATA: dir, WERKBANK_BACKUP: '0' }, undefined, fetcher);
  cookies = await loginOwner(app);
}, 60_000);

beforeEach(async () => {
  calls = [];
  outcome = 'succeeded';
  policy = 'approved';
  returnedCommit = fixture.commit;
  itemProject = fixture.project.name;
  readStatus = 0;
  canComment = true;
  loseReceipt = false;
  paginated = false;
  linkedWorkItem = true;
  rememberedComment = '';
  ordinal++;
  project = (await post('/api/projects', { name: 'Fixture', slug: 'fixture-' + ordinal }, 201))
    .project.id;
}, 30_000);
afterAll(async () => {
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
}, 30_000);

async function post(
  path: string,
  payload: Record<string, unknown>,
  status = 200,
  session = cookies,
) {
  const url = path.startsWith('/') ? path : '/api/flows/' + path;
  const response = await app.inject({ method: 'POST', url, cookies: session, payload });
  expect(response.body).not.toContain('private response');
  expect(response.statusCode, response.body.slice(0, 500)).toBe(status);
  return response.json();
}
async function connect(access: keyof typeof tokens) {
  const result = await post(
    '/api/connections',
    {
      name: access,
      type: 'azure_devops',
      secret: tokens[access],
      config: {
        access,
        tenant: fixture.organization,
        azureProject: fixture.project.name,
        scope: project,
        ...(['repos', 'pipelines'].includes(access)
          ? { repository: fixture.repository }
          : { sample: '42' }),
      },
    },
    201,
  );
  return result.connection.id;
}
async function imported() {
  const connection = await connect('work_items');
  const input = { project, connection, key: '42' };
  const { token } = await post('preview', input);
  const { ref } = await post('import', { ...input, token });
  return { connection, ref };
}
async function reviewSetup() {
  const { connection, ref } = await imported();
  const repositories = await connect('repos');
  const pipelines = await connect('pipelines');
  const azure = { repositories, pipelines, pullRequest: '7', build: '9' };
  return { connection, ref, azure, check: { card: ref, ...azure } };
}

test('imports a single Work Item into the configured Runlane project and verifies its linked pull request', async () => {
  const { check, ref } = await reviewSetup();
  expect(ref).toBe('FIXTURE-' + ordinal + '-1');
  outcome = 'failed';
  expect(await post('azure/check', check)).toMatchObject({ status: 'failed', ready: false });
  outcome = 'succeeded';
  const verified = await post('azure/check', check);
  expect(verified).toMatchObject({
    status: 'passed',
    ready: true,
    repository: fixture.repository,
    commit: fixture.commit,
    branch: fixture.branch,
  });
  await post('azure/link', { ...check, token: verified.token });
  expect(await post('azure/saved', { card: ref })).toMatchObject({
    evidence: { commit: fixture.commit, pullRequest: 7, build: 9 },
  });
  policy = 'rejected';
  expect(await post('azure/check', check)).toMatchObject({ ready: false, policies: [8] });
  policy = 'missing';
  expect(await post('azure/check', check)).toMatchObject({ ready: false, policies: [8] });
  paginated = true;
  await post('azure/check', check, 502);
  paginated = false;
  linkedWorkItem = false;
  await post('azure/check', check, 422);
  linkedWorkItem = true;
  returnedCommit = 'b'.repeat(40);
  await post('azure/check', check, 409);
});

test('rejects foreign local and Azure projects, expired credentials and rate limits', async () => {
  const conn = await connect('work_items');
  const foreign = (await post('/api/projects', { name: 'Another project', slug: 'another' }, 201))
    .project.id;
  await post('preview', { connection: conn, project: foreign, key: '42' }, 403);
  expect(calls).toHaveLength(0);
  itemProject = 'Other Project';
  await post('preview', { connection: conn, project, key: '42' }, 403);
  readStatus = 401;
  expect((await post('preview', { connection: conn, project, key: '42' }, 401)).error.code).toBe(
    'flows.azure_auth',
  );
  readStatus = 429;
  expect(
    (await post('preview', { connection: conn, project, key: '42' }, 429)).error.details.retryAfter,
  ).toBe(8);
});

test('checks policy and local target revision after preview and requires a separate comment credential', async () => {
  const { azure, ref, connection } = await reviewSetup();
  const text = 'Verified in fixture';
  await post('draft', { connection, card: ref, azure, text }, 409);
  expect(calls.filter((call) => call.startsWith('POST'))).toHaveLength(0);
  const comments = await connect('comments');
  const input = { connection: comments, card: ref, azure, text };
  const blocked = await post('draft', input);
  policy = 'rejected';
  await post('send', { ...input, hash: blocked.hash }, 422);
  expect(rememberedComment).toBe('');
  policy = 'approved';
  canComment = false;
  const revoked = await post('draft', input);
  await post('send', { ...input, hash: revoked.hash }, 422);
  expect(rememberedComment).toBe('');
  canComment = true;
  const approved = await post('draft', input);
  expect(await post('send', { ...input, hash: approved.hash })).toEqual({ state: 'done' });
  expect(rememberedComment).toContain('/tasks/fixture-' + ordinal + '/' + ref);
  expect(rememberedComment).toContain(fixture.commit);
  await post('send', { ...input, hash: approved.hash }, 409);
  expect(calls.filter((call) => call.startsWith('POST'))).toHaveLength(2);
});

test('holds uncertain deliveries and during the same owner session rejects changed configuration', async () => {
  const { azure, ref } = await reviewSetup();
  const comments = await connect('comments');
  const input = { connection: comments, card: ref, azure, text: 'Confirmed' };
  const changed = await post('draft', input);
  app.ctx.connections.update(azure.repositories, { secret: tokens.repos }, 'system');
  await post('send', { ...input, hash: changed.hash }, 409);
  const ready = await post('draft', input);
  loseReceipt = true;
  expect((await post('send', { ...input, hash: ready.hash }, 409)).error.code).toBe(
    'flows.unknown',
  );
  const pending = await post('draft', input);
  expect(pending.state).toBe('pending');
  await post('send', { ...input, hash: pending.hash }, 409);
  expect(calls.filter((call) => call.startsWith('POST'))).toHaveLength(1);
});
