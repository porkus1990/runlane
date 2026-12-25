/** Renaming, archiving and deleting a project. */
import { afterEach, beforeEach, expect, test } from 'vitest';
import { scheduler } from './schedule/scheduler.ts';
import { createRunHarness, type RunHarness } from './testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(() => h.close());

const project = () => h.app.ctx.repos.projects.findBySlug('demo')!;
const send = (method: 'PATCH' | 'DELETE', cookies: Record<string, string>, payload: object) =>
  h.app.inject({ method, url: '/api/projects/demo', cookies, payload });

test('a project with an open run cannot be archived', async () => {
  const card = await h.card();
  const run = h.service.enqueue(card.id, { actor: 'system' });
  const refused = await send('PATCH', h.cookies, { archived: true });
  expect(refused.statusCode).toBe(409);
  expect(refused.json().error.code).toBe('board.project_busy');
  expect(project().archived).toBe(false);
  h.service.cancel(run.id, 'system');
  expect((await send('PATCH', h.cookies, { archived: true })).statusCode).toBe(200);
});

test('an archived project starts nothing and can be restored', async () => {
  const card = await h.card({ schedule: { cron: '* * * * *', tz: 'UTC', until: null } });
  // The job exists before the archiving: an hour later it would be due.
  scheduler(h.app.ctx).sync();
  await h.api('PATCH', '/api/projects/demo', { archived: true });
  scheduler(h.app.ctx).tick(new Date(Date.now() + 3_600_000));
  expect(h.app.ctx.repos.cards.search({ project_id: project().id })).toHaveLength(1);
  expect(h.runsOf(card.id)).toEqual([]);
  expect(() => h.service.enqueue(card.id, { actor: 'system' })).toThrow();
  const listed = await h.api('GET', '/api/projects?archived=true');
  expect(listed.projects.map((p: { slug: string }) => p.slug)).toEqual(['demo']);
  await h.api('PATCH', '/api/projects/demo', { archived: false });
  expect(h.service.enqueue(card.id, { actor: 'system' }).status).toBe('queued');
});

test('a restored project does not make up for a one-off time that passed meanwhile', async () => {
  const card = await h.card({ schedule: { at: new Date(Date.now() + 3_600_000).toISOString() } });
  await h.api('PATCH', '/api/projects/demo', { archived: true });
  h.app.ctx.repos.cards.update(card.id, {
    schedule: { at: new Date(Date.now() - 60_000).toISOString() },
  });
  await h.api('PATCH', '/api/projects/demo', { archived: false });
  scheduler(h.app.ctx).tick(new Date(Date.now() + 3_600_000));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(h.runsOf(card.id)).toEqual([]);
  expect(h.app.ctx.repos.cards.get(card.id)!.schedule).toBeNull();
  expect(h.app.ctx.repos.cardComments.listByCard(card.id).at(-1)!.body).toContain('verstrichen');
});

test('a run queued before the archiving is not handed out', async () => {
  const host = h.host();
  const card = await h.card();
  h.service.enqueue(card.id, { actor: 'system' });
  h.app.ctx.repos.projects.update(project().id, { archived: true });
  expect(await h.service.claim(host)).toBeNull();
});

test('the next run is given the changed rules', async () => {
  const host = h.host();
  const card = await h.card();
  await h.api('PATCH', '/api/projects/demo', { rules: 'Nur kleine Schritte.' });
  const { project: assigned } = await h.claim(host, card.id);
  expect(assigned.rules).toBe('Nur kleine Schritte.');
});

test('a wrong key deletes nothing', async () => {
  const card = await h.card();
  for (const payload of [{ confirm: 'dem' }, { confirm: 'DEMO' }, {}]) {
    expect((await send('DELETE', h.cookies, payload)).statusCode).toBe(400);
  }
  expect(project()).toBeTruthy();
  expect(h.app.ctx.repos.cards.get(card.id)).toBeTruthy();
});

test('a lead may neither change, archive nor delete the project', async () => {
  const account = { email: 'lead@example.org', password: 'test-password-for-test' };
  const member = (await h.api('POST', '/api/team', { ...account, name: 'Leitung' })).id;
  const granted = await h.app.inject({
    method: 'PUT',
    url: `/api/team/${member}/projects/${project().id}`,
    cookies: h.cookies,
    payload: { role: 'lead' },
  });
  expect(granted.statusCode).toBe(204);
  h.app.ctx.repos.users.update(member, { must_change_password: false });
  const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: account });
  const cookie = login.cookies[0]!;
  const lead = { [cookie.name]: cookie.value };
  expect((await send('PATCH', lead, { name: 'Neu' })).statusCode).toBe(403);
  expect((await send('PATCH', lead, { archived: true })).statusCode).toBe(403);
  expect((await send('DELETE', lead, { confirm: 'demo' })).statusCode).toBe(403);
  expect(project()).toMatchObject({ name: 'Demo', archived: false });
});
