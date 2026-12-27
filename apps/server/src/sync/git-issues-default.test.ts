/** The engine is the default for issue syncing: what an existing installation sees after the update. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeProvider, type FakeGitProvider } from '@runlane/providers';
import { loadConfig } from '../config.ts';
import { issueSyncService } from '../issues/service.ts';
import { syncEngineOf } from '../modules/sync-engine.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import {
  applyIssueSyncMode,
  ensureLink,
  issueLinksOf,
  setGitIssuesProvider,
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

const project = () => app.ctx.repos.projects.findBySlug('demo')!;
const cards = () => app.ctx.repos.cards.search({ project_id: project().id });

beforeEach(async () => {
  app = await createTestApp({ RUNLANE_ISSUE_SYNC_ENGINE: '0' });
  cookies = await loginOwner(app);
  provider = createFakeProvider();
  issueSyncService(app.ctx).setProviderFactory(() => provider);
  setGitIssuesProvider(app.ctx, () => provider);
  await call('POST', '/api/connections', {
    type: 'github',
    name: 'GitHub',
    secret: 'github_pat_test_value',
  });
  await call('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  await call('POST', `/api/projects/${project().id}/repos`, { provider: 'github', ...repo });
});
afterEach(() => app.close());

describe('the default', () => {
  test('without the variable the engine syncs issues; 0 keeps the old service', () => {
    expect(loadConfig({}).issueSyncEngine).toBe(true);
    expect(loadConfig({ RUNLANE_ISSUE_SYNC_ENGINE: '0' }).issueSyncEngine).toBe(false);
  });

  test('the take-over creates no card twice and writes nothing back', async () => {
    await provider.createIssue(repo, { title: 'Eins', body: 'Text eins' });
    await provider.createIssue(repo, { title: 'Zwei', body: 'Text zwei' });
    await call('PATCH', `/api/projects/${project().id}`, {
      defaults: { issue_sync: 'two_way' },
    });
    await issueSyncService(app.ctx).sync();
    await call('POST', `/api/cards/${cards()[0]!.id}/comments`, { body: 'alt' });
    await issueSyncService(app.ctx).sync();
    const issues = () => provider.issues.map((i) => [i.title, i.body, i.state, i.updated_at]);
    const before = issues();
    const comments = provider.issues.map((i) => i.comments.length);

    (app.ctx.config as { issueSyncEngine: boolean }).issueSyncEngine = true;
    applyIssueSyncMode(app.ctx, { store: settingsStateStore(app.ctx) });
    for (const { link } of issueLinksOf(app.ctx, project().id))
      await syncEngineOf(app.ctx)!.runLink(link.id);

    expect(
      cards()
        .map((c) => c.title)
        .sort(),
    ).toEqual(['Eins', 'Zwei']);
    expect(issues()).toEqual(before);
    expect(provider.issues.map((i) => i.comments.length)).toEqual(comments);
    expect(app.ctx.repos.syncConflicts.list()).toEqual([]);
  });

  test('a link made with the old conflict rule is changed once; a later choice stays', () => {
    const connection = app.ctx.repos.connections.listByType('github')[0]!;
    const projectRepo = {
      ...app.ctx.repos.projectRepos.listByProject(project().id)[0]!,
      connection_id: connection.id,
    };
    const { link } = ensureLink(app.ctx, project(), projectRepo, 'two_way')!;
    // As an older version left it: the old rule and no note.
    app.ctx.repos.settings.delete(
      app.ctx.repos.settings.findByKey(`sync.issue_rule.${link.id}`)!.id,
    );
    app.ctx.repos.syncLinks.update(link.id, { conflict_rule: 'latest_wins' });
    const rule = () => ensureLink(app.ctx, project(), projectRepo, 'two_way')!.link.conflict_rule;
    expect(rule()).toBe('runlane_leads');
    app.ctx.repos.syncLinks.update(link.id, { conflict_rule: 'latest_wins' });
    expect(rule()).toBe('latest_wins');
  });
});
