import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { SESSION_COOKIE } from '../auth/session.ts';
import { hashToken } from '../auth/tokens.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { readLinked } from './links.ts';

let app: FastifyInstance, dir: string, cookies: Record<string, string>, project: string;
const calls: { url: string; body: string; auth: string }[] = [];
const secret = 'synthetic-key-do-not-publish';
const scope = 'https://www.googleapis.com/auth/drive.readonly';
let version = 'v1',
  revoke = false,
  fail = false,
  rotate = '';
const page = '10000000000000000000000000000001';
const mock: typeof fetch = async (input, init) => {
  expect(init?.redirect).toBe('error');
  const url = String(input),
    body = String(init?.body ?? '');
  calls.push({ url, body, auth: new Headers(init?.headers).get('authorization') ?? '' });
  if (rotate) {
    app.ctx.connections.update(rotate, { secret: 'another-secret-for-test' }, 'system');
    rotate = '';
  }
  if (revoke) return new Response('private response ' + secret, { status: 403 });
  if (fail) throw new Error('dropped ' + secret);
  if (url === 'https://api.linear.app/graphql')
    return Response.json(
      body.includes('mutation')
        ? { data: { commentCreate: { success: true } } }
        : {
            data: {
              issue: {
                id: 'bada0c3d-21ea-4359-8450-4cba2a852c8a',
                title: 'Title ' + version,
                identifier: 'ABC-2',
                description: 'body ' + secret,
                updatedAt: version,
                state: { name: 'Done' },
                url: 'https://linear.app/runlane/issue/ABC-2',
              },
            },
          },
    );
  if (url.includes('https://acme.atlassian.net/rest/api/3/issue/'))
    return Response.json(
      url.endsWith('/comment')
        ? { id: '100' }
        : {
            id: '42',
            key: 'ABC-2',
            fields: {
              summary: 'Jira',
              updated: version,
              status: { name: 'Doing' },
              description: {
                type: 'doc',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task' }] }],
              },
            },
          },
    );
  if (url === 'https://sentry.io/api/0/issues/42/')
    return Response.json({
      id: '42',
      shortId: 'ERR-2',
      title: 'Error a@test.net token=12345678',
      status: 'open',
      lastSeen: version,
      count: '12',
      lastRelease: { version: 'rel-' + version },
      permalink: 'https://sentry.io/issues/42/',
      request: { cookies: 'discard-me' },
    });
  if (url.startsWith('https://api.notion.com/v1/pages/'))
    return Response.json({
      id: page,
      archived: false,
      last_edited_time: version,
      properties: { Name: { title: [{ plain_text: 'Knowledge' }] } },
    });
  if (url.includes('/blocks/' + page))
    return Response.json({
      results: [
        {
          type: 'paragraph',
          paragraph: { rich_text: [{ plain_text: url.includes('cursor') ? 'end' : 'restricted' }] },
        },
      ],
      has_more: !url.includes('cursor'),
      next_cursor: 'next',
    });
  if (url === 'https://oauth2.googleapis.com/token')
    return Response.json({
      access_token: 'access-for-test-' + calls.length,
      refresh_token: 'refresh-for-test',
      scope,
    });
  if (url.startsWith('https://www.googleapis.com/drive/v3/files/'))
    return url.includes('alt=media')
      ? new Response('private document')
      : Response.json({
          name: 'Note',
          id: url.includes('doc1') ? 'doc1' : 'file1',
          version,
          trashed: false,
          mimeType: url.includes('doc1') ? 'application/vnd.google-apps.document' : 'text/plain',
        });
  if (url === 'https://docs.googleapis.com/v1/documents/doc1')
    return Response.json({
      documentId: 'doc1',
      body: {
        content: [{ paragraph: { elements: [{ textRun: { content: 'private document' } }] } }],
      },
    });
  if (url === 'https://slack.com/api/chat.postMessage')
    return Response.json({ ok: true, ts: '22' });
  if (url.startsWith('https://graph.microsoft.com/v1.0/teams/')) return Response.json({ id: '43' });
  throw new Error('Unmatched fixture');
};
beforeEach(async () => {
  calls.length = 0;
  version = 'v1';
  revoke = fail = false;
  rotate = '';
  dir = await mkdtemp(join(tmpdir(), 'runlane-flow-'));
  app = await createTestApp({ WERKBANK_DATA: dir, WERKBANK_BACKUP: '0' }, undefined, mock);
  cookies = await loginOwner(app);
  project = (
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { name: 'Sample', slug: 'sample' },
    })
  ).json().project.id;
});
afterEach(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});
const connect = (type: string) =>
  app.ctx.connections.create(
    {
      name: type,
      type,
      config:
        type === 'jira'
          ? { tenant: 'acme', email: 'test@example.com' }
          : type === 'google'
            ? { client_id: 'client' }
            : {},
      secret,
    },
    'system',
  ).id;
async function post(path: string, payload: Record<string, unknown>, status = 200, user = cookies) {
  const r = await app.inject({
    method: 'POST',
    url: path.startsWith('/') ? path : '/api/flows/' + path,
    cookies: user,
    payload,
  });
  expect(r.body).not.toContain(secret);
  expect(r.statusCode, r.body.slice(0, 240)).toBe(status);
  return r.json();
}
async function link(connection: string, key = 'ABC-2') {
  const input = { connection, project, key };
  const preview = await post('preview', input);
  const card = await post('import', { ...input, token: preview.token });
  return { input, preview, card };
}
test.each(['linear', 'jira'])(
  '%s binds one ticket, rejects stale previews and protects local edits',
  async (type) => {
    const connection = connect(type);
    const { input, preview, card } = await link(connection);
    expect(card.ref).toBe('SAMPLE-1');
    await post('import', { ...input, token: preview.token }, 409);
    expect((await link(connection)).card).toEqual(card);
    const row = app.ctx.repos.cards.list()[0]!;
    app.ctx.repos.cards.update(row.id, { body: 'local' });
    const changed = await post('preview', input);
    expect(changed.local.body).toBe('local');
    await post('import', { ...input, token: changed.token }, 409);
    version = 'v2';
    await post('import', { ...input, token: changed.token, replace: true }, 409);
    expect(app.ctx.repos.cards.get(row.id)?.body).toBe('local');
    const fresh = await post('preview', input);
    await post('import', { ...input, token: fresh.token, replace: true });
    expect(app.ctx.repos.cards.list()).toHaveLength(1);
    expect(app.ctx.repos.runs.list()).toHaveLength(0);
    app.ctx.repos.cards.update(row.id, {
      pr: {
        url: 'https://github.com/acme/project/pull/42',
        state: 'open',
        checks: 'success',
        number: 42,
      },
    });
    const msg = { card: card.ref, text: 'Complete', connection };
    const draft = await post('draft', msg);
    expect(draft.text).toContain('/pull/42');
    await post('send', { ...msg, text: 'changed', hash: draft.hash }, 409);
    await post('send', { ...msg, hash: draft.hash });
    expect((await post('draft', msg)).state).toBe('done');
    expect(calls.filter((c) => c.body.includes('Complete'))).toHaveLength(1);
    revoke = true;
    await post('preview', input, 403);
    expect(JSON.stringify(app.ctx.repos.auditLog.list())).not.toContain(secret);
  },
);
test('Sentry recurrence updates the original group and excludes raw event fields', async () => {
  const connection = connect('sentry');
  const { card } = await link(connection, '42');
  version = 'v2';
  expect((await link(connection, '42')).card).toEqual(card);
  const rows = app.ctx.repos.cards.list();
  expect(rows).toHaveLength(1);
  expect(rows[0]?.body).toContain('rel-v2');
  expect(JSON.stringify(rows)).not.toMatch(/discard-me|12345678|a@test.net/);
});
test.each([
  ['google', 'doc1'],
  ['googledrive', 'file1'],
  ['notion', page],
])('%s rechecks version, credential and permission for each read', async (type, key) => {
  const connection = connect(type!);
  if (type === 'google') {
    const consent = await post('/api/connections/' + connection + '/google/authorize', {
      drive: true,
    });
    expect(new URL(consent.url).searchParams.get('scope')).toContain(scope);
    await app.ctx.connections.connectGoogle(
      connection,
      { code: 'test', verifier: 'verifier', redirectUri: 'http://localhost' },
      'system',
    );
  }
  const { preview } = await link(connection, key);
  const content = type === 'notion' ? 'restricted\nend' : 'private document';
  expect(preview.excerpt).toBe(content);
  const row = app.ctx.repos.cards.list()[0]!;
  expect(JSON.stringify(row)).not.toContain('private document');
  expect(JSON.stringify(app.ctx.repos.settings.list())).not.toContain('restricted');
  const run = app.ctx.repos.runs.create({
    card_id: row.id,
    status: 'running',
    attempt: 1,
    executor: 'fake',
    prompt: '',
  });
  expect((await readLinked(app.ctx, run, 'agent:' + run.id)).text).toBe(content);
  if (type === 'google')
    expect(new Set(calls.filter((c) => c.url.includes('documents')).map((c) => c.auth)).size).toBe(
      3,
    );
  version = 'v2';
  await expect(readLinked(app.ctx, run, 'system')).rejects.toMatchObject({ code: 'flows.stale' });
  revoke = true;
  await expect(readLinked(app.ctx, run, 'system')).rejects.toThrow();
  app.ctx.connections.delete(connection, 'system');
  await expect(readLinked(app.ctx, run, 'system')).rejects.toThrow();
});
test('late response after credential replacement is rejected', async () => {
  const connection = connect('sentry');
  rotate = connection;
  await post('preview', { connection, project, key: '42' }, 409);
  expect(app.ctx.repos.cards.list()).toHaveLength(0);
});
test.each(['slack', 'teams'])(
  '%s locks an uncertain delivery, a checked retry is idempotent',
  async (type) => {
    const { card } = await link(connect('sentry'), '42');
    const { id: connection } = await post('chat', { type, name: type, secret });
    const data = {
      connection,
      card: card.ref,
      text: 'Where?',
      ...(type === 'slack'
        ? { thread: '1720000000.111111', channel: 'C12345678' }
        : {
            team: 'bada0c3d-21ea-4359-8450-4cba2a852c8a',
            channel: '19:abcd@thread.tacv2',
            thread: '123456789010',
          }),
    };
    revoke = true;
    const rejected = await post('draft', data);
    expect((await post('send', { ...data, hash: rejected.hash }, 422)).error.code).toBe(
      'flows.rejected',
    );
    expect((await post('draft', data)).state).toBe('ready');
    revoke = false;
    const preview = await post('draft', data);
    expect(preview.text).toContain('/tasks/sample/SAMPLE-1');
    fail = true;
    await post('send', { ...data, hash: preview.hash }, 409);
    expect((await post('draft', data)).state).toBe('pending');
    await post('send', { ...data, hash: preview.hash }, 409);
    const pending = async () => (await app.inject({ url: '/api/flows/pending', cookies })).json();
    expect(await pending()).toMatchObject([{ operation: preview.operation, ref: card.ref }]);
    expect(JSON.stringify(await pending())).not.toContain('Where?');
    const changed = { ...data, text: 'Where exactly?' };
    await post('send', { ...changed, hash: (await post('draft', changed)).hash }, 409);
    await post('reconcile', { operation: preview.operation, performed: false });
    expect(await pending()).toEqual([]);
    fail = false;
    const hash = (await post('draft', data)).hash;
    await post('send', { ...data, hash });
    await post('send', { ...data, hash }, 409);
    expect(calls.filter((c) => c.body.includes('Where?'))).toHaveLength(3);
    expect((await post('draft', data)).state).toBe('done');
  },
);
test('only an independent project reviewer can confirm the exact preview', async () => {
  const row = app.ctx.repos.projects.get(project)!;
  app.ctx.repos.projects.update(project, {
    defaults: { ...row.defaults, independent_approval: true },
  });
  const { card } = await link(connect('sentry'), '42');
  const input = {
    connection: connect('slack'),
    card: card.ref,
    text: 'Check',
    channel: 'C12345678',
    thread: '1720000000.111111',
  };
  const draft = await post('draft', input);
  expect((await post('send', { ...input, hash: draft.hash })).state).toBe('review');
  const user = app.ctx.repos.users.create({
    role: 'member',
    email: 'r@example.org',
    name: 'Member',
    password_hash: 'unused',
    passkeys: [],
  });
  const token = 'test-review-session';
  app.ctx.repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + 60000).toISOString(),
  });
  const member = { [SESSION_COOKIE]: token };
  const list = async () =>
    (await app.inject({ method: 'GET', url: '/api/flows/reviews', cookies: member })).json();
  expect(await list()).toEqual([]);
  await post('draft', input, 403, member);
  app.ctx.repos.access.members.create({ user_id: user.id, project_id: project, role: 'reviewer' });
  const reviews = await list();
  expect(reviews).toHaveLength(1);
  const approval = { id: reviews[0].id, hash: draft.hash, approve: true };
  const path = '/api/projects/' + project + '/flow-review';
  await post(path, approval, 403);
  expect(calls.some((c) => c.url.includes('slack.com'))).toBe(false);
  await post(path, approval, 200, member);
  expect(calls.filter((c) => c.url.includes('slack.com'))).toHaveLength(1);
});
test('concurrent imports cannot create two cards or overwrite a pending edit', async () => {
  const input = { connection: connect('jira'), key: 'ABC-2', project };
  const preview = await post('preview', input);
  const pair = await Promise.all(
    [1, 2].map(() =>
      app.inject({
        method: 'POST',
        url: '/api/flows/import',
        cookies,
        payload: { ...input, token: preview.token },
      }),
    ),
  );
  expect(pair.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(app.ctx.repos.cards.list()).toHaveLength(1);
  const draft = { connection: input.connection, card: 'SAMPLE-1', text: 'Approved' };
  await post('draft', { ...draft, thread: 'invalid' }, 400);
  const msg = await post('draft', draft);
  const posts = await Promise.all(
    [1, 2].map(() =>
      app.inject({
        method: 'POST',
        url: '/api/flows/send',
        cookies,
        payload: { ...draft, hash: msg.hash },
      }),
    ),
  );
  expect(posts.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect(calls.filter((c) => c.url.endsWith('/comment'))).toHaveLength(1);
});
test('compact responses preserve default page size and reject oversized requests', async () => {
  const column = app.ctx.repos.columns.listByProject(project)[0]!;
  app.ctx.db.transaction(() => {
    for (let i = 0; i < 1001; i++)
      app.ctx.repos.cards.create({
        project_id: project,
        column_id: column.id,
        title: 'Page ' + i,
        kind: 'code',
      });
  });
  for (const path of ['projects/' + project + '/board', 'workspace']) {
    const get = (query: string) =>
      app.inject({ cookies, url: '/api/' + path + '?view=compact' + query });
    expect((await get('')).json().next).toBe(500);
    const full = (await get('&limit=1000')).json();
    expect(full.next).toBe(1000);
    const last = (await get('&limit=1000&offset=1000')).json();
    expect(last.next).toBeNull();
    expect(last.rows ?? last.cards).toHaveLength(1);
    expect((await get('&limit=1001')).statusCode).toBe(400);
  }
});
