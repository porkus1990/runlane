import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { SESSION_COOKIE } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { retentionFor } from './retention/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let owner: Record<string, string>;
let member: Record<string, string>;
const ids: Record<string, { card: string; run: string; project: string }> = {};

function seed(slug: string) {
  const { repos } = app.ctx;
  const project = repos.projects.create({ slug, name: slug, sort: `a${slug}` });
  const column = repos.columns.create({
    project_id: project.id,
    name: 'Todo',
    role: 'todo',
    sort: 'a0',
  });
  const card = repos.cards.create({
    project_id: project.id,
    column_id: column.id,
    title: `Title ${slug}`,
    acceptance: 'Quittung gespeichert',
  });
  const run = repos.runs.create({
    card_id: card.id,
    attempt: 1,
    executor: 'claude-code',
    prompt: 'p',
    status: 'awaiting_approval',
  });
  repos.runEvents.create({
    run_id: run.id,
    seq: 0,
    type: 'message',
    payload: { text: 'Die Nadelzahl im Verlauf' },
  });
  repos.approvals.create({
    run_id: run.id,
    card_id: card.id,
    kind: 'tool_call',
    request: {},
    status: 'expired',
  });
  ids[slug] = { card: card.id, run: run.id, project: project.id };
}

beforeAll(async () => {
  app = await createTestApp();
  await app.ready();
  owner = await loginOwner(app);
  seed('mine');
  seed('other');
  const { repos } = app.ctx;
  const user = repos.users.create({
    role: 'member',
    email: 'member@example.org',
    name: 'Member',
    password_hash: 'unused',
    passkeys: [],
  });
  repos.access.members.create({
    user_id: user.id,
    project_id: ids['mine']!.project,
    role: 'developer',
  });
  const token = 'synthetic-search-member-session';
  repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  member = { [SESSION_COOKIE]: token };
});
afterAll(() => app.close());

const get = async (url: string, cookies: Record<string, string>) =>
  (await app.inject({ url, cookies })).json();

test('card search covers the acceptance criteria and stays inside the visible projects', async () => {
  const all = await get('/api/cards?q=ittung+gesp', owner);
  expect(all.cards).toHaveLength(2);
  const own = await get('/api/cards?q=ittung+gesp', member);
  expect(own.cards.map((c: { id: string }) => c.id)).toEqual([ids['mine']!.card]);
  const short = await get('/api/cards?q=Qu', member);
  expect(short.cards).toHaveLength(1);
});

test('run search finds parts of words in messages, only in visible projects', async () => {
  for (const q of ['adelzah', 'Na', '"Nadel']) {
    const found = await get(`/api/runs?q=${encodeURIComponent(q)}`, member);
    expect(found.runs.map((r: { id: string }) => r.id)).toEqual(
      q.startsWith('"') ? [] : [ids['mine']!.run],
    );
  }
  expect((await get('/api/runs?q=adelzah', owner)).runs).toHaveLength(2);
});

test('the approval inbox filters and limits in SQL, per project', async () => {
  expect((await get('/api/approvals?open=1', member)).approvals).toEqual([
    expect.objectContaining({ run_id: ids['mine']!.run, paused: true }),
  ]);
  expect((await get('/api/approvals?open=1&limit=1', owner)).approvals).toHaveLength(1);
  expect((await get('/api/approvals?status=pending', owner)).approvals).toEqual([]);
});

test('retention removes expired event marks and keeps the live ones', async () => {
  app.ctx.repos.eventMarks.add('stripe.event.old', true, -1);
  app.ctx.repos.eventMarks.add('stripe.event.new', true, 90);
  const deleted = await retentionFor(app.ctx, { log: app.log }).run();
  expect(deleted.event_marks).toBe(1);
  expect(app.ctx.repos.eventMarks.findByKey('stripe.event.new')).toBeDefined();
});
