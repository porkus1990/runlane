/** Issue mirroring with the fake provider: no real issue is ever touched. */
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeProvider, type FakeGitProvider } from '@werkbank/providers';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { TRIGGER_JOB } from '../runs/triggers.ts';
import { issueSyncService, type IssueSyncService } from './service.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let provider: FakeGitProvider;
let service: IssueSyncService;

const repo = { owner: 'octo', name: 'demo' };
const later = () => new Date(Date.now() + 60_000).toISOString();
const earlier = () => new Date(Date.now() - 60_000).toISOString();

async function call(method: 'POST' | 'PATCH', url: string, payload: object = {}) {
  const response = await app.inject({ method, url, cookies, payload });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.statusCode === 204 ? null : response.json();
}

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  provider = createFakeProvider();
  service = issueSyncService(app.ctx);
  service.setProviderFactory(() => provider);
  await call('POST', '/api/connections', {
    type: 'github',
    name: 'GitHub',
    secret: 'github_pat_test_value',
  });
  await call('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  await call('POST', '/api/projects/demo/repos', { provider: 'github', ...repo });
});
afterEach(() => app.close());

const setMode = async (issue_sync: 'off' | 'import' | 'two_way') => {
  await call('PATCH', '/api/projects/demo', { defaults: { issue_sync } });
  await service.sync();
};
const cards = () => app.ctx.repos.cards.search({});
const card = () => cards()[0]!;
const column = (role: string) => app.ctx.repos.columns.list().find((c) => c.role === role)!;
const role = () => app.ctx.repos.columns.get(card().column_id)!.role;
const move = (to: string) =>
  call('POST', `/api/cards/${card().id}/move`, { column_id: column(to).id });
const comments = () => app.ctx.repos.cardComments.listByCard(card().id).map((c) => c.body);
const events = (type: string) =>
  app.ctx.repos.cardEvents.listByCard(card().id).filter((e) => e.type === type);
const issue = () => provider.issues[0]!;
const addIssue = (title = 'Fehler', body = 'Text') =>
  provider.createIssue(repo, { title, body, labels: ['bug'] });

describe('import', () => {
  test('is off by default', async () => {
    await addIssue();
    await service.sync();
    expect(cards()).toHaveLength(0);
  });

  test('creates each open issue once, also after archiving the card', async () => {
    await addIssue();
    await addIssue('Zu');
    provider.issues[1]!.state = 'closed';
    await setMode('import');
    await service.sync();
    expect(cards()).toHaveLength(1);
    expect(card()).toMatchObject({ title: 'Fehler', body: 'Text', labels: ['bug'] });
    expect(card().external_ref).toMatchObject({ id: 'octo/demo#1', type: 'issue' });
    expect(role()).toBe('backlog');

    await call('PATCH', `/api/cards/${card().id}`, { archived: true });
    await service.sync();
    expect(cards()).toHaveLength(1);
  });

  test('does not change cards or issues afterwards', async () => {
    await addIssue();
    await setMode('import');
    issue().title = 'Neu';
    await call('PATCH', `/api/cards/${card().id}`, { body: 'lokal' });
    await service.sync();
    expect(card().title).toBe('Fehler');
    expect(issue().body).toBe('Text');
  });

  test('never starts a run, even in a column with a trigger', async () => {
    await call('PATCH', `/api/columns/${column('backlog').id}`, {
      trigger: { on_enter: 'start_run' },
    });
    await addIssue();
    await setMode('import');
    await new Promise((done) => setTimeout(done, 20));
    expect(cards()).toHaveLength(1);
    expect(app.ctx.repos.runs.list()).toHaveLength(0);
    expect(app.ctx.repos.jobs.listByType(TRIGGER_JOB)).toHaveLength(0);
  });
});

describe('two-way', () => {
  beforeEach(async () => {
    await addIssue();
    await setMode('two_way');
  });

  test('carries changes both ways without echoes', async () => {
    issue().title = 'Von GitHub';
    await service.sync();
    expect(card().title).toBe('Von GitHub');

    await call('PATCH', `/api/cards/${card().id}`, { body: 'Von hier' });
    await service.sync();
    expect(issue().body).toBe('Von hier');

    const stamp = issue().updated_at;
    const history = events('updated').length;
    await service.sync();
    await service.sync();
    expect(issue().updated_at).toBe(stamp);
    expect(events('updated')).toHaveLength(history);
    expect(events('issue_conflict')).toHaveLength(0);
  });

  test('mirrors the status as the done column', async () => {
    issue().state = 'closed';
    await service.sync();
    expect(role()).toBe('done');

    await move('todo');
    await service.sync();
    expect(issue().state).toBe('open');

    await move('done');
    await service.sync();
    expect(issue().state).toBe('closed');

    issue().state = 'open';
    await service.sync();
    expect(role()).toBe('backlog');
  });

  test.each([
    ['GitHub', later, 'dort'],
    ['Werkbank', earlier, 'hier'],
  ])('in a conflict the later change wins (%s) and both are kept', async (winner, at, title) => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'hier' });
    Object.assign(issue(), { title: 'dort', updated_at: at() });
    await service.sync();
    expect(card().title).toBe(title);
    expect(issue().title).toBe(title);
    expect(events('issue_conflict')[0]!.payload).toEqual({
      field: 'title',
      werkbank: 'hier',
      github: 'dort',
      winner,
    });
  });

  test('mirrors comments once and keeps foreign ones out of the runs', async () => {
    issue().comments.push({ id: 900, body: 'Hallo', author: 'eve', created_at: later() });
    issue().updated_at = later();
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'Antwort' });
    await service.sync();
    await service.sync();
    issue().updated_at = new Date(Date.now() + 120_000).toISOString();
    await service.sync();

    expect(comments()).toEqual(['Antwort', '**@eve auf GitHub:**\n\nHallo']);
    expect(issue().comments.map((c) => c.body)).toEqual(['Hallo', 'Antwort']);
    const imported = app.ctx.repos.cardComments.listByCard(card().id)[1]!;
    expect(imported.author).toBe('system');
  });

  test('does not publish comments written while it was off', async () => {
    await setMode('off');
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'privat' });
    await setMode('two_way');
    expect(issue().comments).toHaveLength(0);
  });

  test('moving by sync never starts a run', async () => {
    await call('PATCH', `/api/columns/${column('backlog').id}`, {
      trigger: { on_enter: 'start_run' },
    });
    issue().state = 'closed';
    await service.sync();
    issue().state = 'open';
    await service.sync();
    await new Promise((done) => setTimeout(done, 20));
    expect(role()).toBe('backlog');
    expect(app.ctx.repos.jobs.listByType(TRIGGER_JOB)).toHaveLength(0);
    expect(app.ctx.repos.runs.list()).toHaveLength(0);
  });
});

test('the existing webhook starts a sync for issue deliveries', async () => {
  await setMode('import');
  const connection = app.ctx.repos.connections.listByType('github')[0]!;
  const hook = await call('POST', `/api/connections/${connection.id}/webhook`);
  await addIssue();
  const body = JSON.stringify({
    repository: { name: 'demo', owner: { login: 'octo' } },
    issue: { number: 1 },
  });
  const signature = createHmac('sha256', hook.secret).update(body).digest('hex');
  const response = await app.inject({
    method: 'POST',
    url: new URL(hook.url).pathname,
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'issues',
      'x-hub-signature-256': `sha256=${signature}`,
    },
    payload: body,
  });
  expect(response.statusCode).toBe(202);
  await expect.poll(() => cards().length).toBe(1);
});
