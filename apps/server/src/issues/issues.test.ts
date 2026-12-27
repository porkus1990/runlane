/** Issue mirroring with the fake provider: no real issue is ever touched. */
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  createFakeProvider,
  ProviderError,
  type FakeGitProvider,
  type IssueSyncOptions,
  type IssueSyncPage,
} from '@runlane/providers';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { TRIGGER_JOB } from '../runs/triggers.ts';
import { FULL_SYNC_MS, issueSyncService, type IssueSyncService } from './service.ts';

/**
 * `RUNLANE_ISSUE_SYNC_ENGINE=1` runs the same file on the sync engine (SY-6). The few expectations that the engine's
 * rules change are marked `ENGINE`; see docs/sync/git-issues.md, "Bekannte Unterschiede".
 */
const ENGINE = process.env['RUNLANE_ISSUE_SYNC_ENGINE'] === '1';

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
  app = await createTestApp({ RUNLANE_ISSUE_SYNC_ENGINE: ENGINE ? '1' : '0' });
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
    // ENGINE: the origin of a card is `provider: sync` with the connector and the external id (unique per link).
    expect(card().external_ref).toMatchObject(
      ENGINE
        ? { provider: 'sync', type: 'git-issues', id: '1' }
        : { id: 'octo/demo#1', type: 'issue' },
    );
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
    // ENGINE: an import link keeps the card up to date (pull), but never writes to the issue.
    expect(card().title).toBe(ENGINE ? 'Neu' : 'Fehler');
    expect(card().body).toBe('lokal');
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
    ['Runlane', earlier, 'hier'],
  ])('in a conflict the later change wins (%s) and both are kept', async (winner, at, title) => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'hier' });
    Object.assign(issue(), { title: 'dort', updated_at: at() });
    await service.sync();
    expect(card().title).toBe(title);
    expect(issue().title).toBe(title);
    // ENGINE: the rule decides silently (no card event with both texts); the winner is what both sides now hold.
    if (!ENGINE) {
      expect(events('issue_conflict')[0]!.payload).toEqual({
        field: 'title',
        runlane: 'hier',
        github: 'dort',
        winner,
      });
    } else expect(events('issue_conflict')).toHaveLength(0);
  });

  test('mirrors comments once and keeps foreign ones out of the runs', async () => {
    issue().comments.push({ id: 900, body: 'Hallo', author: 'eve', created_at: later() });
    issue().updated_at = later();
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'Antwort' });
    await service.sync();
    await service.sync();
    issue().updated_at = new Date(Date.now() + 120_000).toISOString();
    await service.sync();

    // ENGINE: foreign comments carry the header "(external, <connector>)".
    expect(comments()).toEqual([
      'Antwort',
      ENGINE ? '**eve (external, git-issues):**\n\nHallo' : '**@eve auf GitHub:**\n\nHallo',
    ]);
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
    // ENGINE: a column with a trigger is never the target (rule 1 of the sync plan): the nearest safe one is.
    if (ENGINE) expect(role()).not.toBe('backlog');
    else expect(role()).toBe('backlog');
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

describe('incremental, resumable and paused passes', () => {
  let clock: number;
  let calls: IssueSyncOptions[];
  let answer: (options: IssueSyncOptions) => IssueSyncPage | Error;
  const page = (over: Partial<IssueSyncPage> = {}): IssueSyncPage => ({
    issues: [],
    notModified: false,
    etag: null,
    truncated: false,
    nextPage: null,
    loaded: 0,
    ...over,
  });

  beforeEach(async () => {
    clock = Date.parse('2026-12-17T10:00:00Z');
    service.now = () => clock;
    // The settings event starts a pass of its own; let it finish before the stub is installed.
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'import' } });
    await service.sync();
    calls = [];
    answer = () => page();
    provider.syncIssues = async (_repo, options = {}) => {
      calls.push(options);
      const next = answer(options);
      if (next instanceof Error) throw next;
      return next;
    };
  });

  const info = (number: number, updated_at: string) => ({
    number,
    title: `T${number}`,
    body: '',
    state: 'open' as const,
    labels: [],
    url: `https://github.com/octo/demo/issues/${number}`,
    updated_at,
  });

  test('first pass is full, then only changes since, with the ETag of that request', async () => {
    answer = () => page({ issues: [info(1, '2026-12-17T09:30:00Z')], loaded: 1 });
    await service.sync();
    expect(calls[0]).not.toHaveProperty('since');
    expect(cards()).toHaveLength(1);

    clock += 5 * 60_000;
    answer = () => page({ issues: [info(2, '2026-12-17T10:02:00Z')], etag: '"a"', loaded: 1 });
    await service.sync();
    // Cursor = start of the full pass minus one minute.
    expect(calls[1]).toMatchObject({ since: '2026-12-17T09:59:00.000Z' });
    expect(cards()).toHaveLength(2);

    // The cursor moved to the newest change; this answer carries the ETag for it.
    answer = () => page({ etag: '"b"' });
    await service.sync();
    expect(calls[2]).toMatchObject({ since: '2026-12-17T10:02:00Z' });
    expect(calls[2]).not.toHaveProperty('etag');

    answer = () => page({ notModified: true, etag: '"b"' });
    await service.sync();
    expect(calls[3]).toMatchObject({ since: '2026-12-17T10:02:00Z', etag: '"b"' });
    expect(cards()).toHaveLength(2);
  });

  test('a full pass is repeated after a day', async () => {
    await service.sync();
    await service.sync();
    expect(calls[1]).toHaveProperty('since');
    clock += FULL_SYNC_MS;
    await service.sync();
    expect(calls[2]).not.toHaveProperty('since');
  });

  test('truncation is reported and the next pass continues at the page', async () => {
    answer = () =>
      page({
        issues: [info(1, '2026-12-17T09:30:00Z')],
        truncated: true,
        nextPage: 21,
        loaded: 2000,
      });
    const first = await service.sync();
    // ENGINE: the count is the number of cut passes (the engine does not carry the item count).
    expect(first.truncated).toEqual([{ repo: 'octo/demo', count: ENGINE ? 1 : 2000 }]);
    expect(service.summary().truncated).toBe(true);

    answer = () => page({ issues: [info(2, '2026-12-17T09:31:00Z')], loaded: 40 });
    const second = await service.sync();
    expect(calls[1]).toMatchObject({ page: 21 });
    expect(second.truncated).toEqual([]);
    expect(service.summary().truncated).toBe(false);
    expect(cards()).toHaveLength(2);

    await service.sync();
    expect(calls[2]).not.toHaveProperty('page');
    expect(calls[2]).toHaveProperty('since');
  });

  test('a rate limit pauses until the reported time and then continues', async () => {
    answer = () => new ProviderError('rate_limited', 'GitHub-Limit erreicht.', 429, 120_000);
    const limited = await service.sync();
    expect(limited.paused_until).toBe(new Date(clock + 120_000).toISOString());
    expect(service.summary().paused_until).toBe(limited.paused_until);
    expect(calls).toHaveLength(1);

    // Still paused: no request at all.
    clock += 60_000;
    const waiting = await service.sync();
    expect(waiting.paused_until).toBe(limited.paused_until);
    expect(calls).toHaveLength(1);

    clock += 61_000;
    answer = () => page({ issues: [info(1, '2026-12-17T10:01:00Z')], loaded: 1 });
    const after = await service.sync();
    expect(calls).toHaveLength(2);
    expect(after.paused_until).toBeNull();
    expect(service.summary().paused_until).toBeNull();
    expect(cards()).toHaveLength(1);
  });

  test('diagnostics name a cut list and a pause', async () => {
    answer = () => page({ truncated: true, nextPage: 21, loaded: 2000 });
    await service.sync();
    const { readDiagnostics } = await import('../diagnostics/report.ts');
    expect((await readDiagnostics(app.ctx)).notices).toContain('issue_sync_truncated');
    answer = () => new ProviderError('rate_limited', 'x', 429, 60_000);
    await service.sync();
    expect((await readDiagnostics(app.ctx)).notices).toContain('issue_sync_paused');
  });
});
