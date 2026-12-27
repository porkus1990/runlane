/** The switch `RUNLANE_ISSUE_SYNC_ENGINE` on, off and on again (E-54): one path per repository, nothing doubled or lost. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeProvider, type FakeGitProvider } from '@runlane/providers';
import { issueSyncService } from '../issues/service.ts';
import { syncEngineOf } from '../modules/sync-engine.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import {
  ENGINE_ACTIVE_KEY,
  applyIssueSyncMode,
  issueLinksOf,
  setGitIssuesProvider,
  settingsStateStore,
} from './git-issues-link.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let provider: FakeGitProvider;
const repo = { owner: 'octo', name: 'demo' };
const calls = { engine: 0, legacy: 0 };
const COUNTED = ['syncIssues', 'listIssues', 'updateIssue', 'listIssueComments', 'commentIssue'];

/** The provider as one path sees it: every call that reads or writes issues is counted for that path. */
function counted(path: 'engine' | 'legacy'): FakeGitProvider {
  return new Proxy(provider, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function' || !COUNTED.includes(String(prop))) return value;
      return (...args: unknown[]) => {
        calls[path] += 1;
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

async function call(method: 'POST' | 'PATCH', url: string, payload: object = {}) {
  const response = await app.inject({ method, url, cookies, payload });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

const project = () => app.ctx.repos.projects.findBySlug('demo')!;
const cards = () => app.ctx.repos.cards.search({ project_id: project().id });
const links = () => issueLinksOf(app.ctx, project().id);
const engine = () => syncEngineOf(app.ctx)!;
const setSwitch = (on: boolean) => {
  (app.ctx.config as { issueSyncEngine: boolean }).issueSyncEngine = on;
};
/** A restart with the switch in the given state. */
const restart = (on: boolean) => {
  setSwitch(on);
  return applyIssueSyncMode(app.ctx, { store: settingsStateStore(app.ctx) });
};
/** One pass of the old service (it also runs the engine part when the switch is on). */
const legacyPass = () => issueSyncService(app.ctx).sync();
const engineRuns = () =>
  links().reduce((n, l) => n + app.ctx.repos.syncRuns.latestByLink(l.link.id, 500).length, 0);
const reset = () => {
  calls.engine = 0;
  calls.legacy = 0;
};
const byNumber = (n: number) => provider.issues.find((i) => i.number === n)!;
const cardOf = (title: string) => cards().find((c) => c.title === title);
const doneColumn = () =>
  app.ctx.repos.columns.listByProject(project().id).find((c) => c.role === 'done')!;

beforeEach(async () => {
  reset();
  app = await createTestApp({ RUNLANE_ISSUE_SYNC_ENGINE: '1' });
  cookies = await loginOwner(app);
  provider = createFakeProvider();
  issueSyncService(app.ctx).setProviderFactory(() => counted('legacy'));
  setGitIssuesProvider(app.ctx, () => counted('engine'));
  await call('POST', '/api/connections', {
    type: 'github',
    name: 'GitHub',
    secret: 'github_pat_test_value',
  });
  await call('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  await call('POST', '/api/projects/demo/repos', { provider: 'github', ...repo });
});
afterEach(() => app.close());

describe.each(['import', 'two_way'] as const)('on, off, on again (%s)', (mode) => {
  const twoWay = mode === 'two_way';

  async function engineOn() {
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: mode } });
    await expect.poll(() => links().length).toBe(1);
    await engine().idle();
  }

  test('exactly one path per state, no double cards, no lost changes', async () => {
    await provider.createIssue(repo, { title: 'Eins', body: 'Text eins' });
    await provider.createIssue(repo, { title: 'Zwei', body: 'Text zwei' });
    await engineOn();

    // --- on: the engine imports, the old service only forwards ---
    reset();
    await legacyPass();
    expect(
      cards()
        .map((c) => c.title)
        .sort(),
    ).toEqual(['Eins', 'Zwei']);
    expect(calls.engine).toBeGreaterThan(0);
    expect(calls.legacy).toBe(0);

    // --- off: the old service takes over, the engine holds the link ---
    const handed = restart(false);
    expect(handed).toMatchObject({ mode: 'legacy', paused: 1 });
    expect(app.ctx.repos.settings.findByKey(ENGINE_ACTIVE_KEY)?.value).toEqual({ active: false });
    expect(links()).toHaveLength(1);
    expect(links()[0]!.link).toMatchObject({
      status: 'paused',
      last_error_code: 'awaiting_switch',
    });
    // Even a resumed link does not run (schedule or by hand).
    app.ctx.repos.syncLinks.update(links()[0]!.link.id, {
      status: 'active',
      next_run_at: '2000-01-01T00:00:00.000Z',
    });
    const runsBefore = engineRuns();
    engine().tick();
    await engine().idle();
    expect(await engine().runLink(links()[0]!.link.id)).toEqual({
      status: 'skipped',
      reason: 'held',
    });
    expect(engineRuns()).toBe(runsBefore);
    app.ctx.repos.syncLinks.update(links()[0]!.link.id, { status: 'paused' });

    // Changes while the old service works: a new issue and a remote change; (two-way) a local change.
    await provider.createIssue(repo, { title: 'Drei', body: 'Text drei' });
    Object.assign(byNumber(1), {
      title: 'Eins neu',
      updated_at: new Date(Date.now() + 1000).toISOString(),
    });
    if (twoWay) {
      await call('PATCH', `/api/cards/${cardOf('Zwei')!.id}`, { body: 'Text zwei lokal' });
    }
    reset();
    await legacyPass();
    expect(calls.legacy).toBeGreaterThan(0);
    expect(calls.engine).toBe(0);
    expect(cards()).toHaveLength(3);
    expect(cardOf('Drei')).toBeDefined();
    if (twoWay) {
      expect(cardOf('Eins neu')).toBeDefined();
      expect(byNumber(2).body).toBe('Text zwei lokal');
    }
    expect(engineRuns()).toBe(runsBefore);

    // More changes in the off state, then a second pass: still one card per issue.
    await legacyPass();
    expect(cards()).toHaveLength(3);

    // --- on again: the links take over what the old service did ---
    await provider.createIssue(repo, { title: 'Vier', body: 'Text vier' });
    if (twoWay) {
      Object.assign(byNumber(3), {
        body: 'Text drei neu',
        updated_at: new Date(Date.now() + 2000).toISOString(),
      });
      await call('PATCH', `/api/cards/${cardOf('Eins neu')!.id}`, { title: 'Eins lokal' });
      await call('POST', `/api/cards/${cardOf('Zwei')!.id}/move`, { column_id: doneColumn().id });
    }
    const result = restart(true);
    expect(result).toMatchObject({ mode: 'engine' });
    expect(links()[0]!.link.status).toBe('active');
    reset();
    await legacyPass();
    await engine().idle();
    await engine().runLink(links()[0]!.link.id);
    expect(calls.legacy).toBe(0);
    expect(calls.engine).toBeGreaterThan(0);
    // One card per issue, none twice.
    expect(cards()).toHaveLength(4);
    expect(cardOf('Vier')).toBeDefined();
    // What changed on the issue side only is offered as a hint on the card, never applied by itself.
    expect(
      app.ctx.repos.syncConflicts
        .list()
        .map((c) => [c.field, app.ctx.repos.syncItems.get(c.item_id)!.external_id]),
    ).toEqual(twoWay ? [['text', '3']] : [['title', '1']]);
    if (twoWay) {
      expect(byNumber(1).title).toBe('Eins lokal');
      expect(cardOf('Drei')!.body).toBe('Text drei');
      expect(byNumber(3).body).toBe('Text drei neu');
      expect(byNumber(2).state).toBe('closed');
      // Nothing comes back and nothing is sent again.
      const stamp = byNumber(1).updated_at;
      await engine().runLink(links()[0]!.link.id);
      await engine().runLink(links()[0]!.link.id);
      expect(byNumber(1).updated_at).toBe(stamp);
      expect(cards()).toHaveLength(4);
    }
  });

  test('comments are neither posted nor read twice across the switch', async () => {
    await provider.createIssue(repo, { title: 'Eins', body: 'Text' });
    await engineOn();
    await engine().runLink(links()[0]!.link.id);
    const card = cards()[0]!;
    if (twoWay) {
      await call('POST', `/api/cards/${card.id}/comments`, { body: 'Hier' });
      await engine().runLink(links()[0]!.link.id);
      expect(byNumber(1).comments).toHaveLength(1);
    }
    restart(false);
    await legacyPass();
    await legacyPass();
    restart(true);
    await legacyPass();
    await engine().runLink(links()[0]!.link.id);
    if (twoWay) {
      expect(byNumber(1).comments).toHaveLength(1);
      expect(app.ctx.repos.cardComments.listByCard(card.id)).toHaveLength(1);
    }
    expect(cards()).toHaveLength(1);
  });
});

describe('the switch is off from the start', () => {
  test('a link of a project the old service does not cover still runs', async () => {
    await provider.createIssue(repo, { title: 'Eins' });
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'import' } });
    await expect.poll(() => links().length).toBe(1);
    await engine().idle();
    setSwitch(false);
    // The project switches the old service off: nothing else would sync, so the link is not held.
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'off' } });
    app.ctx.repos.syncLinks.update(links()[0]!.link.id, { status: 'active' });
    const outcome = await engine().runLink(links()[0]!.link.id);
    expect(outcome.status).toBe('succeeded');
  });

  test('the old service mirrors a repository even though a link exists', async () => {
    await call('PATCH', '/api/projects/demo', { defaults: { issue_sync: 'import' } });
    await expect.poll(() => links().length).toBe(1);
    await engine().idle();
    restart(false);
    await provider.createIssue(repo, { title: 'Neu' });
    reset();
    await legacyPass();
    expect(cards()).toHaveLength(1);
    expect(calls.legacy).toBeGreaterThan(0);
    expect(calls.engine).toBe(0);
  });

  test('a start with the switch off and nothing handed over changes no card', () => {
    const result = restart(false);
    expect(result).toMatchObject({ mode: 'legacy', handedOver: 0, paused: 0 });
    expect(cards()).toHaveLength(0);
  });
});
