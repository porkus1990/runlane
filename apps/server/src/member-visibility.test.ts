/** A member finds comments and reads runs of their own projects only. */
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { SESSION_COOKIE } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { runService } from './runs/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let owner: Record<string, string>;
let member: Record<string, string>;
let bound: { authorization: string };
const ids: Record<string, string> = {};

const get = async (url: string, auth: object) => (await app.inject({ url, ...auth })).json();
const refs = (body: { cards: { ref: string }[] }) => body.cards.map((c) => c.ref);

beforeAll(async () => {
  app = await createTestApp();
  owner = await loginOwner(app);
  runService(app.ctx).sweep = () => {};
  const post = async (url: string, payload: object) =>
    (await app.inject({ method: 'POST', url, cookies: owner, payload })).json();
  for (const slug of ['mine', 'other']) {
    const made = await post('/api/projects', { slug, name: slug });
    ids[slug] = made.project.id;
    const { card } = await post(`/api/projects/${slug}/cards`, {
      title: `${slug} card`,
      column_id: made.columns[0].id,
    });
    await post(`/api/cards/${card.ref}/comments`, { body: `${slug} saw a pelican (ü)` });
    app.ctx.repos.runs.create({
      card_id: card.id,
      attempt: 1,
      status: 'succeeded',
      executor: 'fake',
      prompt: 'synthetic',
    });
  }
  const user = app.ctx.repos.users.create({
    role: 'member',
    email: 'member@example.org',
    name: 'synthetic member',
    password_hash: 'unused',
    passkeys: [],
  });
  app.ctx.repos.access.members.create({
    user_id: user.id,
    project_id: ids['mine']!,
    role: 'viewer',
  });
  app.ctx.repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken('synthetic-member-session'),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  member = { [SESSION_COOKIE]: 'synthetic-member-session' };
  const token = await post('/api/api-tokens', {
    name: 'synthetic-bound',
    scopes: ['api:read'],
    project_id: ids['other'],
  });
  bound = { authorization: 'Bearer ' + (token.secret as string) };
});
afterAll(() => app.close());

test('the card search finds text of comments, also below three characters', async () => {
  const all = { cookies: owner };
  expect(refs(await get('/api/cards?q=pelican', all)).sort()).toEqual(['MINE-1', 'OTHER-1']);
  expect(refs(await get('/api/cards?q=' + encodeURIComponent('ü)'), all)).sort()).toEqual([
    'MINE-1',
    'OTHER-1',
  ]);
  expect((await get('/api/projects/mine/cards?view=ids&q=pelican', all)).ids).toHaveLength(1);
});

test('comment matches of other projects stay hidden', async () => {
  const mine = { cookies: member };
  expect(refs(await get('/api/cards?q=pelican', mine))).toEqual(['MINE-1']);
  expect(refs(await get('/api/cards?q=other%20saw', mine))).toEqual([]);
  expect(refs(await get('/api/cards?q=' + encodeURIComponent('ü)'), mine))).toEqual(['MINE-1']);
  expect(
    (await app.inject({ url: '/api/projects/other/cards?q=pelican', cookies: member })).statusCode,
  ).toBeGreaterThanOrEqual(403);
  expect(refs(await get('/api/cards?q=pelican', { headers: bound }))).toEqual(['OTHER-1']);
});

test('the run list of a member holds runs of their projects only', async () => {
  const runs = (await get('/api/runs', { cookies: member })).runs;
  expect(runs.map((r: { card: { ref: string } }) => r.card.ref)).toEqual(['MINE-1']);
  expect((await get(`/api/runs?project_id=${ids['other']}`, { cookies: member })).runs).toEqual([]);
  expect((await get('/api/runs?status=succeeded&q=other', { cookies: member })).runs).toEqual([]);
});
