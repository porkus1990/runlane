import { claudeState } from './claude-login.ts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { loginState } from './codex-login.ts';

// Assembled at runtime so that secret scanners do not flag the source.
const PAT = 'github_pat_' + 'fakeToken'.repeat(5) + 'ab12';
const API_KEY = 'sk-ant-api03-' + 'fakeKey'.repeat(6) + 'cd34';

interface Call {
  host: string;
  method: string;
  path: string;
  authorization: string;
  body: unknown;
}

let app: FastifyInstance;
let cookies: Record<string, string>;
let calls: Call[];
let logs: string[];
/** `METHOD /path` → status (and body) of the fake service. */
let answers: Record<string, number | [number, unknown, Record<string, string>?]>;

const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? 'GET';
  const headers = init?.headers as Record<string, string>;
  calls.push({
    host: url.host,
    method,
    path: url.pathname,
    authorization: headers['Authorization']!,
    body: init?.body,
  });
  const answer = answers[`${method} ${url.pathname}`];
  if (answer === undefined) throw new TypeError('network down');
  const [status, body, extra] = Array.isArray(answer) ? answer : [answer, {}];
  return new Response(JSON.stringify(body), { status, headers: extra ?? {} });
};

beforeEach(async () => {
  calls = [];
  logs = [];
  answers = {};
  app = await createTestApp({}, { write: (line) => logs.push(line) }, fetcher);
  cookies = await loginOwner(app);
});
afterEach(() => app.close());

const request = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });

async function create(type = 'github', secret = PAT, config: object = {}) {
  const response = await request('POST', '/api/connections', {
    type,
    name: 'Test',
    secret,
    config,
  });
  expect(response.statusCode).toBe(201);
  return response.json().connection;
}

const check = async (id: string) => (await request('POST', `/api/connections/${id}/check`)).json();

test('only the logged-in owner can check the embedded Codex login', async () => {
  const url = '/api/connections/codex-login';
  expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
  expect((await request('GET', url)).json()).toEqual({ status: 'unavailable' });
});

test('Codex reports only the authentication method and never assumes success', () => {
  expect(loginState('Logged in using ChatGPT\n', true)).toBe('chatgpt');
  expect(loginState('Logged in using an API key - fake', true)).toBe('apiKey');
  expect(loginState('Not logged in', false)).toBe('signedOut');
  expect(loginState('Logged in using ChatGPT', false)).toBe('unknown');
  expect(loginState('unrecognized output', true)).toBe('unknown');
});

/** A token with every right on `me/repo`. */
const allGranted = () => ({
  'GET /user': 200,
  'GET /user/repos': [
    200,
    [
      { full_name: 'me/public', private: false },
      { full_name: 'me/repo', private: true },
    ],
  ] as [number, unknown],
  'GET /repos/me/repo': [200, { private: true }] as [number, unknown],
  'GET /repos/me/repo/commits': 409,
  'POST /repos/me/repo/git/refs': 422,
  'GET /repos/me/repo/pulls': 200,
  'POST /repos/me/repo/pulls': 422,
  'GET /repos/me/repo/issues': 200,
  'POST /repos/me/repo/issues': 422,
  'POST /user/repos': 422,
});

describe('secrets', () => {
  test('are stored encrypted and only returned masked', async () => {
    const connection = await create();
    expect(connection).toMatchObject({ status: 'unchecked', secret_hint: 'github_pat_…ab12' });
    expect(connection).not.toHaveProperty('secret_ref');
    const list = await request('GET', '/api/connections');
    expect(list.body).not.toContain(PAT);
    expect(JSON.stringify(app.ctx.repos.secrets.list())).not.toContain(PAT);
    expect(logs.join('')).not.toContain(PAT);
    expect(app.ctx.redactor.redact(`x ${PAT}`)).toBe('x [redacted]');
  });

  test('getSecret returns the value and writes the audit log', async () => {
    const { id } = await create();
    expect(app.ctx.connections.getSecret(id, { actor: 'agent:run1', purpose: 'git.push' })).toBe(
      PAT,
    );
    // Entries of the same millisecond have no fixed order: look for the entry, not for the first one.
    const used = app.ctx.repos.auditLog.listRecent(10).filter((e) => e.action === 'secret.used');
    expect(used).toHaveLength(1);
    expect(used[0]).toMatchObject({
      actor: 'agent:run1',
      target: id,
      details: { purpose: 'git.push' },
    });
    const log = await request('GET', '/api/audit-log');
    expect(log.body).toContain('secret.created');
    expect(log.body).not.toContain(PAT);
  });

  test('replacing resets the status, deleting removes the secret', async () => {
    const { id } = await create('anthropic', API_KEY);
    answers['GET /v1/models'] = 200;
    await check(id);
    const next = 'sk-ant-api03-' + 'other'.repeat(6) + 'zz99';
    const patched = await request('PATCH', `/api/connections/${id}`, { secret: next });
    expect(patched.json().connection).toMatchObject({
      status: 'unchecked',
      secret_hint: 'sk-ant-api03-…zz99',
    });
    expect(patched.json().connection.config).not.toHaveProperty('last_check');
    expect((await request('DELETE', `/api/connections/${id}`)).statusCode).toBe(204);
    expect(app.ctx.repos.secrets.list()).toEqual([]);
    expect((await request('GET', '/api/connections')).json().connections).toEqual([]);
  });

  test('claude.ai subscription tokens are refused', async () => {
    for (const body of [
      { type: 'claude-oauth', secret: 'whatever-value' },
      { type: 'anthropic', secret: 'sk-ant-oat01-' + 'x'.repeat(40) },
    ]) {
      const response = await request('POST', '/api/connections', { name: 'x', ...body });
      expect(response.json().error.code).toBe('connections.claude_token');
    }
    expect(app.ctx.repos.secrets.list()).toEqual([]);
  });

  test('bad repository names are refused, last_check cannot be injected', async () => {
    for (const repository of ['a', 'a/../b', 'a/..', '../user', 'a/b?x=1']) {
      const response = await request('POST', '/api/connections', {
        type: 'github',
        name: 'x',
        config: { repository },
      });
      expect(response.json().error.code, repository).toBe('connections.invalid_repository');
    }
    const connection = await create('github', PAT, { last_check: { code: 'ok' } });
    expect(connection.config).toEqual({});
  });

  test('the API needs a session, a token is not enough', async () => {
    expect((await app.inject('/api/connections')).statusCode).toBe(401);
    const token = await request('POST', '/api/api-tokens', {
      name: 't',
      scopes: ['api:write'],
      confirm_global_write: true,
    });
    const response = await app.inject({
      url: '/api/connections',
      headers: { authorization: `Bearer ${token.json().secret}` },
    });
    expect(response.statusCode).toBe(403);
  });
});

test('a late successful check cannot approve a replacement credential', async () => {
  answers = allGranted();
  const { id } = await create();
  const service = app.ctx.connections;
  const original = service.check(id, 'system');
  service.update(id, { secret: PAT + 'new' }, 'system');
  await expect(original).rejects.toMatchObject({ code: 'connections.changed' });
  expect(service.get(id)).toMatchObject({ status: 'unchecked', last_checked_at: null, scopes: [] });
  expect((await service.check(id, 'system')).result.code).toBe('ok');
});
test('deleting the connection while checking never recreates it', async () => {
  const { id } = await create();
  const call = app.ctx.connections.check(id, 'system');
  app.ctx.connections.delete(id, 'system');
  await expect(call).rejects.toMatchObject({ statusCode: 404 });
  expect(app.ctx.connections.list()).toEqual([]);
});

describe('github check', () => {
  test('all rights present, on the first private repository', async () => {
    answers = allGranted();
    const { id } = await create();
    const { connection, result } = await check(id);
    expect(result).toMatchObject({ code: 'ok', repository: 'me/repo', missing: [] });
    expect(connection.status).toBe('ok');
    expect(connection.scopes).toEqual([
      'metadata:read',
      'contents:write',
      'pull_requests:write',
      'issues:write',
    ]);
    expect(calls.every((c) => c.authorization === `Bearer ${PAT}`)).toBe(true);
    // Write probes never carry content, and nothing probes creating repositories unasked.
    expect(calls.filter((c) => c.method === 'POST').every((c) => c.body === '{}')).toBe(true);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/user/repos')).toEqual([]);
  });

  test('missing rights are listed one by one', async () => {
    answers = {
      ...allGranted(),
      'POST /repos/me/repo/git/refs': 403,
      'GET /repos/me/repo/pulls': 403,
      'POST /user/repos': 403,
    };
    const { id } = await create('github', PAT, { repository: 'me/repo', create_repos: true });
    const { connection, result } = await check(id);
    expect(connection.status).toBe('error');
    expect(result.code).toBe('missing_permissions');
    expect(result.missing).toEqual([
      { permission: 'contents', needed: 'write', granted: 'read' },
      { permission: 'pull_requests', needed: 'write', granted: 'none' },
      { permission: 'administration', needed: 'write', granted: 'none' },
    ]);
    // No write probe where even reading is forbidden.
    expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/pulls'))).toBe(false);
    // The result survives a reload.
    const list = await request('GET', '/api/connections');
    expect(list.json().connections[0].config.last_check.missing).toHaveLength(3);
  });

  test('switched-off issues are not a missing right', async () => {
    answers = { ...allGranted(), 'GET /repos/me/repo/issues': 410 };
    const { id } = await create();
    expect((await check(id)).result.code).toBe('ok');
  });

  test.each([
    ['invalid_token', { 'GET /user': 401 }],
    ['rate_limited', { 'GET /user': [403, {}, { 'x-ratelimit-remaining': '0' }] }],
    ['unexpected', { 'GET /user': 500 }],
    ['unreachable', {}],
    ['no_repository', { 'GET /user': 200, 'GET /user/repos': [200, []] }],
  ] as const)('%s', async (code, fake) => {
    answers = fake as unknown as typeof answers;
    const { id } = await create();
    const { connection, result } = await check(id);
    expect(result.code).toBe(code);
    expect(connection.status).toBe('error');
  });

  test('a repository the token cannot see', async () => {
    answers = { 'GET /user': 200, 'GET /repos/me/other': 404 };
    const { id } = await create('github', PAT, { repository: 'me/other' });
    expect((await check(id)).result.code).toBe('repository_not_found');
  });
});

describe('anthropic check', () => {
  test.each([
    [200, 'ok'],
    [401, 'invalid_token'],
    [403, 'forbidden'],
    [529, 'unexpected'],
  ])('HTTP %i → %s', async (status, code) => {
    answers['GET /v1/models'] = status;
    const { id } = await create('anthropic', API_KEY);
    expect((await check(id)).result.code).toBe(code);
    expect(calls[0]!.authorization).toBe(`Bearer ${API_KEY}`);
  });

  test('other types cannot be checked', async () => {
    const { id } = await create('gemini', 'some-gemini-value');
    const response = await request('POST', `/api/connections/${id}/check`);
    expect(response.json().error.code).toBe('connections.no_check');
  });
});

test.each([
  [200, 'ok'],
  [401, 'invalid_token'],
  [403, 'forbidden'],
  [429, 'rate_limited'],
] as const)('OpenAI model list HTTP %i', async (status, code) => {
  answers['GET /v1/models'] = status;
  const { id } = await create('openai', 'fake-openai-value');
  expect((await check(id)).result.code).toBe(code);
  expect(calls[0]).toMatchObject({
    host: 'api.openai.com',
    authorization: 'Bearer fake-openai-value',
  });
});

test('Claude login exposes only the boolean result', () => {
  expect(claudeState('{"loggedIn":true,"email":"a@example.org"}')).toBe('connected');
  expect(claudeState('{"loggedIn":false}')).toBe('signedOut');
  expect(claudeState('unexpected')).toBe('unknown');
});

test.each([
  ['jira', { tenant: 'beta', email: 'alex@example.org' }],
  ['jira', { tenant: 'alpha', email: 'sam@example.org' }],
  ['n8n', { tenant: 'beta' }],
] as const)('changing a %s account target requires new credentials', async (type, config) => {
  const initial =
    type === 'jira' ? { tenant: 'alpha', email: 'alex@example.org' } : { tenant: 'alpha' };
  const account = await create(type, 'synthetic-key', initial);
  const path = '/api/connections/' + account.id;
  const same = await request('PATCH', path, { config: { ...initial, tenant: ' ALPHA ' } });
  expect(same.statusCode).toBe(200);
  const reject = await request('PATCH', path, { config });
  expect(reject.statusCode).toBe(400);
  expect(reject.json().error.code).toBe('connections.target_needs_secret');
  expect(
    (await request('GET', '/api/connections'))
      .json()
      .connections.find((item: { id: string }) => item.id === account.id).config,
  ).toEqual(initial);
  const update = await request('PATCH', path, { config, secret: 'replacement-key' });
  expect(update.statusCode).toBe(200);
  expect(update.json().connection).toMatchObject({ config, status: 'unchecked' });
  expect(calls).toHaveLength(0);
});
