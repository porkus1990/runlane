/**
 * Issue mirroring as it runs by default: on the sync engine, where Runlane leads. The same courses as
 * `issues.test.ts` and `issues-edges.test.ts` (which cover the old service, `RUNLANE_ISSUE_SYNC_ENGINE=0`): a
 * change of an issue becomes a hint on the card, local changes arrive at the issue, nothing is doubled.
 */
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeProvider, ProviderError, type FakeGitProvider } from '@runlane/providers';
import { TRIGGER_JOB } from '../runs/triggers.ts';
import { applyIssueSyncMode, issueLinksOf, settingsStateStore } from '../sync/git-issues-link.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { issueSyncService, type IssueSyncService } from './service.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let provider: FakeGitProvider;
let service: IssueSyncService;
let clock: number;

const repo = { owner: 'octo', name: 'demo' };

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
  clock = Date.now();
  service.now = () => clock;
  await call('POST', '/api/connections', {
    type: 'github',
    name: 'GitHub',
    secret: 'github_pat_test_value',
  });
  await call('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  await call('POST', '/api/projects/demo/repos', { provider: 'github', ...repo });
});
afterEach(() => app.close());

/** A pass after enough time that a change which failed is due again. */
const sync = () => {
  clock += 60 * 60_000;
  return service.sync();
};
const setMode = async (issue_sync: 'off' | 'import' | 'two_way') => {
  await call('PATCH', '/api/projects/demo', { defaults: { issue_sync } });
  return sync();
};
const cards = () => app.ctx.repos.cards.search({});
const card = () => cards()[0]!;
const column = (role: string) => app.ctx.repos.columns.list().find((c) => c.role === role)!;
const role = () => app.ctx.repos.columns.get(card().column_id)!.role;
const move = (to: string) =>
  call('POST', `/api/cards/${card().id}/move`, { column_id: column(to).id });
const comments = () => app.ctx.repos.cardComments.listByCard(card().id).map((c) => c.body);
const hints = () =>
  app.ctx.repos.syncConflicts
    .list()
    .filter((c) => c.state === 'open')
    .map((c) => c.field);
const issue = () => provider.issues[0]!;
/** A change of the issue by somebody else. */
const elsewhere = (patch: Partial<FakeGitProvider['issues'][number]>) =>
  Object.assign(issue(), patch, { updated_at: new Date((clock += 1000)).toISOString() });
const addIssue = (title = 'Fehler', body = 'Text') =>
  provider.createIssue(repo, { title, body, labels: ['bug'] });

describe('import', () => {
  test('is off by default', async () => {
    await addIssue();
    await sync();
    expect(cards()).toHaveLength(0);
  });

  test('creates each open issue once, also after archiving the card', async () => {
    await addIssue();
    await addIssue('Zu');
    provider.issues[1]!.state = 'closed';
    await setMode('import');
    await sync();
    expect(cards()).toHaveLength(1);
    expect(card()).toMatchObject({ title: 'Fehler', body: 'Text', labels: ['bug'] });
    expect(card().external_ref).toMatchObject({ provider: 'sync', type: 'git-issues', id: '1' });
    expect(role()).toBe('backlog');

    await call('PATCH', `/api/cards/${card().id}`, { archived: true });
    await sync();
    expect(cards()).toHaveLength(1);
  });

  test('a change of the issue becomes a hint and nothing is written to the issue', async () => {
    await addIssue();
    await setMode('import');
    elsewhere({ title: 'Neu' });
    await call('PATCH', `/api/cards/${card().id}`, { body: 'lokal' });
    await sync();
    expect(card()).toMatchObject({ title: 'Fehler', body: 'lokal' });
    expect(hints()).toEqual(['title']);
    expect(issue().body).toBe('Text');
  });
});

describe('two-way', () => {
  beforeEach(async () => {
    await addIssue();
    await setMode('two_way');
  });

  test('a change of the issue is offered, a local change arrives, without echoes', async () => {
    elsewhere({ title: 'Von GitHub' });
    await sync();
    expect(card().title).toBe('Fehler');
    expect(hints()).toEqual(['title']);

    await call('PATCH', `/api/cards/${card().id}`, { body: 'Von hier' });
    await sync();
    expect(issue()).toMatchObject({ title: 'Von GitHub', body: 'Von hier' });

    const stamp = issue().updated_at;
    await sync();
    await sync();
    expect(issue().updated_at).toBe(stamp);
    expect(card()).toMatchObject({ title: 'Fehler', body: 'Von hier' });
    expect(cards()).toHaveLength(1);
  });

  test('the column closes and reopens the issue; a closed issue only leaves a hint', async () => {
    await move('done');
    await sync();
    expect(issue().state).toBe('closed');
    await move('todo');
    await sync();
    expect(issue().state).toBe('open');
    // One pass that sees the reopened issue, then somebody closes it.
    await sync();

    elsewhere({ state: 'closed' });
    await sync();
    expect(role()).toBe('todo');
    expect(hints()).toEqual(['status']);
  });

  test('both sides changed one text field: nothing is sent, the hint waits for a decision', async () => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'hier' });
    elsewhere({ title: 'dort' });
    await sync();
    await sync();
    expect(card().title).toBe('hier');
    expect(issue().title).toBe('dort');
    expect(hints()).toEqual(['title']);
  });

  test('both sides changed the status: Runlane wins and sends it', async () => {
    await move('done');
    elsewhere({ body: 'auch dort', state: 'open' });
    await sync();
    await sync();
    expect(role()).toBe('done');
    expect(issue().state).toBe('closed');
  });

  test('comments are mirrored once each way', async () => {
    issue().comments.push({
      id: 900,
      body: 'Hallo',
      author: 'eve',
      created_at: new Date(clock).toISOString(),
    });
    elsewhere({});
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'Antwort' });
    await sync();
    await sync();
    elsewhere({});
    await sync();
    expect(comments()).toEqual(['Antwort', '**eve (external, git-issues):**\n\nHallo']);
    expect(issue().comments.map((c) => c.body)).toEqual(['Hallo', 'Antwort']);
  });

  test('does not publish comments written while it was off', async () => {
    await setMode('off');
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'privat' });
    await setMode('two_way');
    await sync();
    expect(issue().comments).toHaveLength(0);
  });

  test('a host without comment listing mirrors no comments back', async () => {
    delete provider.listIssueComments;
    issue().comments.push({ id: 1, body: 'dort', author: 'eve', created_at: 'x' });
    elsewhere({});
    await sync();
    expect(comments()).toEqual([]);
  });

  test('a failed push is reported without the token and repeated', async () => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'hier' });
    const update = provider.updateIssue;
    provider.updateIssue = async () => {
      throw new ProviderError('network', 'weg github_pat_test_value');
    };
    const failed = await sync();
    expect(JSON.stringify(failed)).not.toContain('github_pat_test_value');
    expect(issue().title).toBe('Fehler');
    expect(card().title).toBe('hier');
    provider.updateIssue = update;
    await sync();
    expect(issue().title).toBe('hier');
  });

  test('a change of the issue neither starts a run nor withdraws a waiting start', async () => {
    await call('PATCH', `/api/columns/${column('backlog').id}`, {
      trigger: { on_enter: 'start_run' },
    });
    app.ctx.repos.jobs.create({
      type: TRIGGER_JOB,
      payload: { card_id: card().id },
      run_at: new Date(clock + 24 * 60 * 60_000).toISOString(),
    });
    elsewhere({ body: 'fremd' });
    await sync();
    expect(card().body).toBe('Text');
    expect(app.ctx.repos.jobs.listByType(TRIGGER_JOB)).toHaveLength(1);
    expect(app.ctx.repos.runs.list()).toHaveLength(0);
  });

  test('a link a person paused stays paused after a restart and a changed setting', async () => {
    const link = () => issueLinksOf(app.ctx, app.ctx.repos.projects.list()[0]!.id)[0]!.link;
    const patch = (status: string) =>
      call('PATCH', `/api/projects/demo/sync-links/${link().id}`, { status });
    await patch('paused');
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'später' });
    await sync();
    applyIssueSyncMode(app.ctx, { store: settingsStateStore(app.ctx) });
    expect(link().status).toBe('paused');
    await setMode('off');
    await setMode('two_way');
    expect(link().status).toBe('paused');
    expect(issue().comments).toHaveLength(0);

    await patch('active');
    await sync();
    expect(issue().comments.map((c) => c.body)).toEqual(['später']);
    // Paused by the setting, not by the person: the setting resumes it.
    await setMode('off');
    expect(link().status).toBe('paused');
    await setMode('import');
    expect(link().status).toBe('active');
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

describe('cards that already stand for an issue', () => {
  beforeEach(async () => {
    await addIssue();
  });

  const linked = async (external_ref: object) => {
    await call('POST', '/api/projects/demo/cards', {
      column_id: column('backlog').id,
      title: 'vorhanden',
    });
    app.ctx.repos.cards.update(card().id, { external_ref } as never);
  };

  test.each([
    ['a link without address', { provider: 'github', type: 'issue', id: 'Octo/Demo#1' }],
    [
      'an address that differs from the id',
      { provider: 'github', type: 'issue', id: 'x', url: 'https://github.com/octo/demo/issues/1' },
    ],
  ])('%s prevents a second import', async (_name, ref) => {
    await linked(ref);
    await setMode('two_way');
    await sync();
    expect(cards()).toHaveLength(1);
    expect(issue().title).toBe('Fehler');
  });
});
