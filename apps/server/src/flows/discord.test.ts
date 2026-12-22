import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createTestApp, loginOwner } from '../testing/app.ts';

const guild = '100000000000000001';
const channel = '100000000000000002';
const thread = '100000000000000003';
const bot = '100000000000000004';
const role = '100000000000000005';
const foreign = '100000000000000006';
const secondThread = '100000000000000007';
const questionId = '100000000000000008';
const answerId = '100000000000000009';
const secret = 'fixture.discord.token';
const view = 1n << 10n;
const history = 1n << 16n;
const reply = 1n << 38n;
const base = 'https://discord.com/api/v10';
let app: FastifyInstance;
let dir: string;
let cookies: Record<string, string>;
let project: string;
let card: string;
let connection: string;
let calls: string[];
let writes: { path: string; body: Record<string, unknown> }[];
let state: {
  permissions: bigint;
  archive?: boolean;
  lock?: boolean;
  parent?: string;
  guild?: string;
  private?: boolean;
  membership?: boolean;
  denyBot?: bigint;
  denyEveryone?: bigint;
  allowRole?: bigint;
  readError?: number;
  postError?: number;
  badReceipt?: boolean;
  emptyReceipt?: boolean;
};

const fetcher: typeof fetch = async (input, init) => {
  const url = String(input);
  expect(url.startsWith(base + '/')).toBe(true);
  expect(init?.redirect).toBe('error');
  expect(new Headers(init?.headers).get('authorization')).toBe('Bot ' + secret);
  const path = url.slice(base.length);
  calls.push(path);
  const error = (status: number) =>
    new Response('fixture response including ' + secret, {
      status,
      headers: { 'Retry-After': '4' },
    });
  if (init?.method === 'POST') {
    writes.push({ path, body: JSON.parse(String(init.body)) });
    if (state.postError) return error(state.postError);
    if (state.emptyReceipt) return new Response('', { status: 200 });
    return Response.json({
      id: writes.length === 1 ? questionId : answerId,
      channel_id: state.badReceipt ? foreign : thread,
      author: { id: bot },
    });
  }
  expect(init?.method).toBe('GET');
  if (path === '/users/@me')
    return state.readError ? error(state.readError) : Response.json({ id: bot, bot: true });
  if (path === '/guilds/' + guild + '/members/' + bot)
    return Response.json({ user: { id: bot }, roles: [role] });
  if (path === '/guilds/' + guild + '/roles')
    return Response.json([
      { id: guild, permissions: '0' },
      { id: role, permissions: String(state.permissions) },
    ]);
  if (path === '/channels/' + channel)
    return Response.json({
      id: channel,
      guild_id: guild,
      type: 0,
      permission_overwrites: [
        { id: guild, type: 0, allow: '0', deny: String(state.denyEveryone ?? 0n) },
        { id: role, type: 0, allow: String(state.allowRole ?? 0n), deny: '0' },
        { id: bot, type: 1, allow: '0', deny: String(state.denyBot ?? 0n) },
      ],
    });
  if (path === '/channels/' + thread || path === '/channels/' + secondThread)
    return Response.json({
      type: state.private ? 12 : 11,
      id: path.endsWith(thread) ? thread : secondThread,
      parent_id: state.parent ?? channel,
      guild_id: state.guild ?? guild,
      thread_metadata: { archived: !!state.archive, locked: !!state.lock },
    });
  if (path === '/channels/' + thread + '/thread-members/' + bot)
    return state.membership ? Response.json({ id: thread, user_id: bot }) : error(404);
  throw new Error('Unmatched fixture');
};

async function request(
  path: string,
  body?: Record<string, unknown>,
  status = 200,
  method: 'POST' | 'PATCH' | 'GET' = 'POST',
  session = cookies,
) {
  const response = await app.inject({
    method,
    url: path.startsWith('/') ? path : '/api/flows/' + path,
    cookies: session,
    ...(body && { payload: body }),
  });
  expect(response.body).not.toContain(secret);
  expect(response.statusCode, response.body.slice(0, 300)).toBe(status);
  return response.json();
}
const toggle = (replies = true) => request('chat/' + connection, { replies }, 200, 'PATCH');
const probe = (status = 200) => request('chat/' + connection + '/check', { thread }, status);
const msg = (text = 'Fixture question @everyone <@&100000000000000012>') => ({
  connection,
  card,
  text,
  thread,
});

async function addCard(projectId: string) {
  const column = app.ctx.repos.columns.listByProject(projectId)[0]!;
  const data = await request(
    '/api/projects/' + projectId + '/cards',
    { title: 'Fixture card', column_id: column.id },
    201,
  );
  return data.card.ref as string;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'runlane-discord-'));
  app = await createTestApp({ WERKBANK_DATA: dir, WERKBANK_BACKUP: '0' }, undefined, fetcher);
  cookies = await loginOwner(app);
  project = (await request('/api/projects', { name: 'Fixture', slug: 'fixture' }, 201)).project.id;
}, 90_000);

beforeEach(async () => {
  state = { permissions: view | history | reply };
  calls = [];
  writes = [];
  card = await addCard(project);
  const account = await request('chat', {
    type: 'discord',
    name: 'Discord fixture',
    secret,
    target: { project, guild, channel },
  });
  expect(account.config).toEqual({ project, guild, channel, replies: false });
  expect(account.secret_hint).toBeNull();
  connection = account.id;
});

afterAll(async () => {
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('sends a reviewed question and answer only to the selected thread, with durable receipts', async () => {
  await request('draft', msg(), 422);
  expect(calls).toEqual([]);
  expect(await probe()).toEqual({
    read: true,
    reply: true,
    enabled: false,
    archived: false,
    locked: false,
  });
  await toggle();
  const draft = await request('draft', msg());
  expect(draft.target).toContain(guild + ' · ' + channel + ' · ' + thread);
  expect(draft.text).toContain('/tasks/fixture/FIXTURE-1');
  expect(writes).toEqual([]);
  await request('send', { ...msg('Changed'), hash: draft.hash }, 409);
  await request('send', { ...msg(), thread: secondThread, hash: draft.hash }, 409);
  expect(writes).toEqual([]);
  const sent = await request('send', { ...msg(), hash: draft.hash });
  expect(sent).toEqual({
    state: 'done',
    discord: {
      messageId: questionId,
      runlaneUrl: app.ctx.config.publicUrl + '/tasks/fixture/FIXTURE-1',
    },
  });
  await request('send', { ...msg(), hash: draft.hash }, 409);
  const answer = msg('Fixture answer');
  const reviewed = await request('draft', answer);
  expect((await request('send', { ...answer, hash: reviewed.hash })).discord.messageId).toBe(
    answerId,
  );
  expect(writes.map(({ path }) => path)).toEqual(
    Array(2).fill('/channels/' + thread + '/messages'),
  );
  expect(writes[0]?.body).toMatchObject({
    allowed_mentions: { parse: [], replied_user: false },
    flags: 4,
    enforce_nonce: true,
    content: draft.text,
  });
  expect(writes[0]?.body.nonce).toMatch(/^[a-f0-9]{25}$/);
  expect(writes[0]?.body.nonce).not.toBe(writes[1]?.body.nonce);
  await toggle(false);
  await request('draft', answer, 422);
  const evidence = JSON.stringify(
    app.ctx.repos.auditLog.list().filter((row) => row.action === 'flow.sent'),
  );
  expect(evidence).toContain(questionId);
  expect(evidence).toContain(answerId);
  expect(evidence).toContain(sent.discord.runlaneUrl);
  expect(evidence).not.toContain(msg().text);
});

test('read-only access cannot send, and effective channel overwrites apply in Discord order', async () => {
  state.denyEveryone = reply;
  expect(await probe()).toMatchObject({ read: true, reply: false });
  await toggle();
  expect((await request('draft', msg(), 403)).error.code).toBe('flows.discord_write');
  state.allowRole = reply;
  expect(await probe()).toMatchObject({ read: true, reply: true });
  const draft = await request('draft', msg());
  state.denyBot = view;
  expect((await request('send', { ...msg(), hash: draft.hash }, 403)).error.code).toBe(
    'flows.discord_read',
  );
  expect(writes).toHaveLength(0);
  delete state.denyBot;
  state.permissions |= 1n << 3n;
  await probe(403);
  expect(writes).toHaveLength(0);
});

test.each([
  ['archived', { archive: true }, 422],
  ['locked', { lock: true }, 422],
  ['wrong parent', { parent: foreign }, 403],
  ['wrong guild', { guild: foreign }, 403],
  ['private thread with no membership', { private: true }, 403],
] as const)('fails closed at send for a %s thread', async (_label, change, status) => {
  await toggle();
  const draft = await request('draft', msg());
  state = { ...state, ...change };
  await request('send', { ...msg(), hash: draft.hash }, status);
  expect(writes).toHaveLength(0);
  expect(calls).not.toContain('/channels/' + foreign);
});

test('allows checking a private thread the bot already belongs to', async () => {
  state.private = state.membership = true;
  expect(await probe()).toMatchObject({ read: true, reply: true });
  expect(calls.at(-1)).toBe('/channels/' + thread + '/thread-members/' + bot);
  expect(writes).toHaveLength(0);
});

test('does not request Discord for a foreign project, a substituted channel, or an unauthenticated probe', async () => {
  await toggle();
  const other = (await request('/api/projects', { name: 'Other', slug: 'other' }, 201)).project.id;
  const anotherCard = await addCard(other);
  await request('draft', { ...msg(), card: anotherCard }, 403);
  await request('draft', { ...msg(), channel: foreign }, 400);
  await request('chat/' + connection + '/check', { thread }, 401, 'POST', {});
  expect(calls).toHaveLength(0);
});

test('handles expired credentials and rate limits without automatic retry', async () => {
  await toggle();
  state.readError = 401;
  expect((await probe(401)).error.code).toBe('flows.discord_auth');
  delete state.readError;
  const draft = await request('draft', msg());
  state.postError = 429;
  const limited = await request('send', { ...msg(), hash: draft.hash }, 429);
  expect(limited.error).toMatchObject({ code: 'flows.discord_rate', details: { retryAfter: 4 } });
  expect(writes).toHaveLength(1);
  expect((await request('draft', msg())).state).toBe('ready');
});

test.each([
  ['an unrelated', { badReceipt: true }],
  ['an empty', { emptyReceipt: true }],
] as const)(
  '%s receipt keeps the delivery locked without provider replay',
  async (_label, change) => {
    await toggle();
    const draft = await request('draft', msg());
    state = { ...state, ...change };
    expect((await request('send', { ...msg(), hash: draft.hash }, 409)).error.code).toBe(
      'flows.unknown',
    );
    const pending = await request('pending', undefined, 200, 'GET');
    expect(pending).toContainEqual(
      expect.objectContaining({ operation: draft.operation, check: false }),
    );
    expect((await request('draft', msg())).state).toBe('pending');
    await request(
      'reconcile',
      { operation: draft.operation, performed: false, reason: 'Receipt absent' },
      409,
    );
    expect(writes).toHaveLength(1);
  },
);
