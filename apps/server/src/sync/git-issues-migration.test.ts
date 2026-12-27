/** Upgrade from the old issue mirroring to the engine (SY-6): old state in, links out, nothing doubled or echoed. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeProvider, signWebhook, type FakeGitProvider } from '@runlane/providers';
import { issueSyncService } from '../issues/service.ts';
import { syncEngineOf } from '../modules/sync-engine.ts';
import { syncWebhooksOf } from '../modules/sync-hooks.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import {
  MIGRATION_KEY,
  setGitIssuesProvider,
  issueLinksOf,
  migrateIssueSync,
  settingsStateStore,
} from './git-issues-link.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let provider: FakeGitProvider;
const repo = { owner: 'octo', name: 'demo' };

async function call(method: 'POST' | 'PATCH', url: string, payload: object = {}) {
  const response = await app.inject({ method, url, cookies, payload });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

beforeEach(async () => {
  app = await createTestApp({ RUNLANE_ISSUE_SYNC_ENGINE: '1' });
  cookies = await loginOwner(app);
  provider = createFakeProvider();
  setGitIssuesProvider(app.ctx, () => provider);
  issueSyncService(app.ctx).setProviderFactory(() => provider);
  await call('POST', '/api/connections', {
    type: 'github',
    name: 'GitHub',
    secret: 'github_pat_test_value',
  });
  await call('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  await call('POST', '/api/projects/demo/repos', { provider: 'github', ...repo });
});
afterEach(() => app.close());

const project = () => app.ctx.repos.projects.findBySlug('demo')!;
const cards = () => app.ctx.repos.cards.search({});
/** The old service's world: the mode is set without the event that would already switch the links. */
const setLegacyMode = (mode: 'import' | 'two_way') =>
  app.ctx.repos.projects.update(project().id, {
    defaults: { ...project().defaults, issue_sync: mode },
  });
const links = () => issueLinksOf(app.ctx, project().id);
const runLink = async () => {
  const engine = syncEngineOf(app.ctx)!;
  const outcome = await engine.runLink(links()[0]!.link.id);
  expect(outcome.status).toBe('succeeded');
  return outcome;
};
/** The app already ran the migration on an empty database at start; the old state is "from before the upgrade". */
const rearm = () => {
  const marker = app.ctx.repos.settings.findByKey(MIGRATION_KEY);
  if (marker) app.ctx.repos.settings.delete(marker.id);
};
const migrate = () => migrateIssueSync(app.ctx, { store: settingsStateStore(app.ctx) });

describe.each(['import', 'two_way'] as const)('upgrade with an old %s state', (mode) => {
  beforeEach(async () => {
    await provider.createIssue(repo, { title: 'Fehler', body: 'Text', labels: ['bug'] });
    await provider.createIssue(repo, { title: 'Zweiter', body: '' });
    setLegacyMode(mode);
    // The world before the upgrade: only the old service works, the engine part and the hand-over do not exist yet.
    const service = issueSyncService(app.ctx);
    const { engineSync, owns } = service;
    service.engineSync = null;
    service.owns = () => false;
    const config = app.ctx.config as { issueSyncEngine: boolean };
    config.issueSyncEngine = false;
    await service.sync();
    config.issueSyncEngine = true;
    service.engineSync = engineSync;
    service.owns = owns;
    expect(cards()).toHaveLength(2);
    rearm();
  });

  test('creates source, board and link per repository and takes over the linked cards', () => {
    const result = migrate();
    expect(result).toMatchObject({ done: true, projects: 1, links: 1, items: 2 });
    const [{ link, source, board }] = links() as [ReturnType<typeof links>[number]];
    expect(link).toMatchObject({
      direction: mode,
      conflict_rule: 'runlane_leads',
      status: 'active',
    });
    expect(source).toMatchObject({ connector: 'git-issues', new_boards: 'ignore' });
    expect((source.config as { scope: string }).scope).toBe(mode === 'two_way' ? 'all' : 'open');
    expect(board).toMatchObject({ external_board_id: 'octo/demo', state: 'linked' });
    const items = app.ctx.repos.syncItems.listByLink(link.id);
    expect(items.map((i) => i.external_id).sort()).toEqual(['1', '2']);
    expect(items.every((i) => i.card_id !== null)).toBe(true);
    const audit = app.ctx.repos.auditLog
      .list()
      .findLast((a) => a.action === 'sync.migrated_issue_sync');
    expect(audit?.details).toMatchObject({ projects: 1, links: 1, items: 2 });
  });

  test('is idempotent', () => {
    migrate();
    const again = migrate();
    expect(again.done).toBe(false);
    expect(links()).toHaveLength(1);
    expect(app.ctx.repos.settings.findByKey(MIGRATION_KEY)).toBeDefined();
  });

  test('the first and the next run create no card and change nothing', async () => {
    migrate();
    const before = cards().map((c) => [c.id, c.title, c.body, c.column_id, c.updated_at]);
    const issues = JSON.stringify(provider.issues);
    const first = await runLink();
    expect(first).toMatchObject({
      counts: expect.not.objectContaining({ created: expect.anything() }),
    });
    const second = await runLink();
    expect(second).toMatchObject({
      counts: expect.not.objectContaining({ created: expect.anything() }),
    });
    expect(cards().map((c) => [c.id, c.title, c.body, c.column_id, c.updated_at])).toEqual(before);
    expect(JSON.stringify(provider.issues)).toBe(issues);
    expect(app.ctx.repos.syncConflicts.list()).toHaveLength(0);
  });

  test('the old service leaves the repository to the engine', async () => {
    migrate();
    await provider.createIssue(repo, { title: 'Neu' });
    // One pass of the service runs the engine part: the new issue becomes exactly one card.
    await issueSyncService(app.ctx).sync();
    expect(cards()).toHaveLength(3);
    await runLink();
    expect(cards()).toHaveLength(3);
    expect(issueSyncService(app.ctx).summary()).toEqual({ truncated: false, paused_until: null });
  });

  test('a rate-limit pause of the old service becomes the due time of the link', async () => {
    const until = new Date(Date.now() + 10 * 60_000).toISOString();
    app.ctx.repos.settings.setValue(`issue_sync.repo.${project().id}.octo/demo#0`, {
      scope: mode === 'two_way' ? 'all' : 'open',
      since: null,
      etag: null,
      full_at: null,
      resume: null,
      truncated: null,
      backoff_until: until,
    });
    migrate();
    expect(links()[0]!.link).toMatchObject({ next_run_at: until, last_error_code: 'rate_limited' });
  });
});

describe('with the engine', () => {
  test('changing issue_sync switches the link, off pauses it', async () => {
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'import' } });
    await expect.poll(() => links().length).toBe(1);
    expect(links()[0]!.link.direction).toBe('import');
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'two_way' } });
    await expect.poll(() => links()[0]!.link.direction).toBe('two_way');
    expect((links()[0]!.source.config as { scope: string }).scope).toBe('all');
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'off' } });
    await expect.poll(() => links()[0]!.link.status).toBe('paused');
  });

  test('a delivery at the new webhook entry starts a run of the link', async () => {
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'import' } });
    await expect.poll(() => links().length).toBe(1);
    await syncEngineOf(app.ctx)!.idle();
    await provider.createIssue(repo, { title: 'Fehler' });
    const linkId = links()[0]!.link.id;
    const runs = () => app.ctx.repos.syncRuns.latestByLink(linkId, 20).length;
    const before = runs();
    const { secret } = syncWebhooksOf(app.ctx)!.createSecret(linkId, 'system');
    const body = JSON.stringify({
      repository: { name: 'demo', owner: { login: 'octo' } },
      issue: { number: 1 },
    });
    const headers = {
      'content-type': 'application/json',
      'x-github-event': 'issues',
      'x-github-delivery': 'delivery-1',
      'x-hub-signature-256': signWebhook(secret, body),
    };
    const send = () =>
      app.inject({ method: 'POST', url: `/api/sync/hooks/${linkId}`, headers, payload: body });
    expect((await send()).statusCode).toBe(202);
    await expect.poll(() => cards().length).toBe(1);
    expect(runs()).toBe(before + 1);
    // The same delivery id again is a replay: no second run.
    expect((await send()).statusCode).toBe(202);
    await syncEngineOf(app.ctx)!.idle();
    expect(runs()).toBe(before + 1);
    // A wrong signature is refused like an unknown link.
    const bad = await app.inject({
      method: 'POST',
      url: `/api/sync/hooks/${linkId}`,
      headers: {
        ...headers,
        'x-hub-signature-256': 'sha256=00',
        'x-github-delivery': 'delivery-2',
      },
      payload: body,
    });
    expect(bad.statusCode).toBe(404);
  });

  test('the deprecated sync route still answers in the old form and names its successor', async () => {
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'import' } });
    await expect.poll(() => links().length).toBe(1);
    await syncEngineOf(app.ctx)!.idle();
    await provider.createIssue(repo, { title: 'Fehler' });
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects/demo/issues/sync',
      cookies,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['deprecation']).toBe('true');
    expect(String(response.headers['link'])).toContain('successor-version');
    expect(response.json()).toEqual({ imported: 1, errors: [], truncated: [], paused_until: null });
  });
});

describe('two-way through the engine (end to end)', () => {
  const issue = () => provider.issues[0]!;
  const card = () => cards()[0]!;
  const column = (role: string) => app.ctx.repos.columns.list().find((c) => c.role === role)!;

  beforeEach(async () => {
    await provider.createIssue(repo, { title: 'Fehler', body: 'Text' });
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'two_way' } });
    await expect.poll(() => links().length).toBe(1);
    await syncEngineOf(app.ctx)!.idle();
    await runLink();
    expect(cards()).toHaveLength(1);
  });

  test('title, text, state and a comment of the card reach the issue once', async () => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'Neu', body: 'Anders' });
    await call('POST', `/api/cards/${card().id}/move`, { column_id: column('done').id });
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'Antwort' });
    await runLink();
    expect(issue()).toMatchObject({ title: 'Neu', body: 'Anders', state: 'closed' });
    expect(issue().comments.map((c) => c.body)).toEqual(['Antwort']);
    // Nothing is sent twice and nothing comes back as a foreign comment.
    const stamp = issue().updated_at;
    await runLink();
    await runLink();
    expect(issue().updated_at).toBe(stamp);
    expect(issue().comments).toHaveLength(1);
    expect(app.ctx.repos.cardComments.listByCard(card().id)).toHaveLength(1);
  });

  test('by default a title changed on both sides waits for a person', async () => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'hier' });
    Object.assign(issue(), {
      title: 'dort',
      updated_at: new Date(Date.now() + 60_000).toISOString(),
    });
    await runLink();
    expect(card().title).toBe('hier');
    expect(issue().title).toBe('dort');
    expect(app.ctx.repos.syncConflicts.countOpen()).toBe(1);
  });

  test.each([
    ['the later change on the issue side wins', 60_000, 'dort'],
    ['the later change on the card side wins', -60_000, 'hier'],
  ])('latest_wins: %s', async (_name, offset, winner) => {
    app.ctx.repos.syncLinks.update(links()[0]!.link.id, { conflict_rule: 'latest_wins' });
    await call('PATCH', `/api/cards/${card().id}`, { title: 'hier' });
    Object.assign(issue(), {
      title: 'dort',
      updated_at: new Date(Date.now() + offset).toISOString(),
    });
    await runLink();
    expect(card().title).toBe(winner);
    expect(issue().title).toBe(winner);
    expect(app.ctx.repos.syncConflicts.list()).toHaveLength(0);
  });
});
