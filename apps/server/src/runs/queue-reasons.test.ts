/** Why a queued card still waits: every limit has its own reason. */
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { WorkCard } from '@runlane/shared/workspace';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(() => h.close());

const row = async (cardId: string): Promise<WorkCard> =>
  (await h.api('GET', '/api/workspace')).cards.find((c: WorkCard) => c.id === cardId);

const queue = (cardId: string) => h.service.enqueue(cardId, { actor: 'system' });

test('the project limit names the running card of the same project', async () => {
  const host = h.host();
  const first = await h.card();
  const second = await h.card();
  await h.claim(host, first.id);
  queue(second.id);
  expect(await row(second.id)).toMatchObject({
    queueReason: 'project_limit',
    queueBlocker: { ref: 'DEMO-1', limit: 1 },
  });
  expect(await h.service.claim(host)).toBeNull();
});

test('a higher project limit starts the second card', async () => {
  const host = h.host();
  const first = await h.card();
  const second = await h.card();
  await h.claim(host, first.id);
  queue(second.id);
  await h.api('PATCH', '/api/projects/demo', { defaults: { max_parallel_runs: 2 } });
  expect((await h.service.claim(host))?.card.id).toBe(second.id);
});

test('the global limit and busy runners have their own reasons', async () => {
  h.defaults({ max_parallel_runs: 5 });
  const host = h.host();
  const first = await h.card();
  const second = await h.card();
  await h.claim(host, first.id);
  queue(second.id);
  h.app.ctx.repos.runners.update(host.id, { status: 'busy' });
  expect(await row(second.id)).toMatchObject({ queueReason: 'runner_busy' });
  await h.api('PATCH', '/api/automation', { max_parallel: 1 });
  expect(await row(second.id)).toMatchObject({ queueReason: 'global_limit' });
  expect(await row(second.id)).not.toHaveProperty('queueBlocker');
});

test('none of the capacity limits asks the owner to act', async () => {
  const host = h.host();
  const first = await h.card();
  const second = await h.card();
  await h.claim(host, first.id);
  queue(second.id);
  const counts = await h.api('GET', '/api/workspace?view=counts');
  expect(counts.count).toBe(0);
});

test('a member sees only the running card of the own project', async () => {
  const account = { email: 'member@example.org', password: 'test-password-for-test' };
  const host = h.host();
  const first = await h.card();
  const second = await h.card();
  await h.claim(host, first.id);
  queue(second.id);
  await h.api('POST', '/api/projects', { slug: 'other', name: 'Other' });
  const member = (await h.api('POST', '/api/team', { ...account, name: 'Team' })).id;
  const project = h.app.ctx.repos.projects.findBySlug('demo')!.id;
  const granted = await h.app.inject({
    method: 'PUT',
    url: '/api/team/' + member + '/projects/' + project,
    cookies: h.cookies,
    payload: { role: 'developer' },
  });
  expect(granted.statusCode).toBe(204);
  h.app.ctx.repos.users.update(member, { must_change_password: false });
  const login = await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: account });
  const cookie = login.cookies[0]!;
  const seen = await h.app.inject({
    url: '/api/workspace',
    cookies: { [cookie.name]: cookie.value },
  });
  const cards: WorkCard[] = seen.json().cards;
  expect(cards.every((c) => c.project_id === project)).toBe(true);
  expect(cards.find((c) => c.id === second.id)?.queueBlocker?.ref).toBe('DEMO-1');
});
