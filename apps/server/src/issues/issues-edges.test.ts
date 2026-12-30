/** Issue mirroring around the edges: missing connections, failures, echoes and engine hand-over. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  createFakeProvider,
  ProviderError,
  type FakeGitProvider,
  type IssueSyncPage,
} from '@runlane/providers';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { TRIGGER_JOB } from '../runs/triggers.ts';
import { issueSyncService, type IssueSyncService, type SyncResult } from './service.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let provider: FakeGitProvider;
let service: IssueSyncService;

const repo = { owner: 'octo', name: 'demo' };

async function call(method: 'POST' | 'PATCH', url: string, payload: object = {}) {
  const response = await app.inject({ method, url, cookies, payload });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.statusCode === 204 ? null : response.json();
}

const connect = (name = 'GitHub') =>
  call('POST', '/api/connections', { type: 'github', name, secret: `github_pat_${name}` });
const addRepo = (extra: object = {}) =>
  call('POST', '/api/projects/demo/repos', { provider: 'github', ...repo, ...extra });
const setMode = async (issue_sync: 'off' | 'import' | 'two_way') => {
  await call('PATCH', '/api/projects/demo', { defaults: { issue_sync } });
  return service.sync();
};
const cards = () => app.ctx.repos.cards.search({});
const card = () => cards()[0]!;
const column = (role: string) => app.ctx.repos.columns.list().find((c) => c.role === role)!;
const comments = () => app.ctx.repos.cardComments.listByCard(card().id).map((c) => c.body);
const issue = () => provider.issues[0]!;
const addIssue = (title = 'Fehler', body = 'Text') =>
  provider.createIssue(repo, { title, body, labels: [] });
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
  // These tests are about the old service; the engine (the default) has its own.
  app = await createTestApp({ RUNLANE_ISSUE_SYNC_ENGINE: '0' });
  cookies = await loginOwner(app);
  provider = createFakeProvider();
  service = issueSyncService(app.ctx);
  service.setProviderFactory(() => provider);
  await call('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
});
afterEach(() => app.close());

describe('choosing the connection', () => {
  test('without one the pass says so and reads nothing', async () => {
    await addRepo();
    await addIssue();
    const result = await setMode('import');
    expect(result.errors).toEqual(['octo/demo: Keine GitHub-Verbindung gewählt.']);
    expect(cards()).toHaveLength(0);
  });

  test('with two connections the repository has to name one', async () => {
    await connect('eins');
    await connect('zwei');
    const second = app.ctx.repos.connections.listByType('github')[1]!;
    await addRepo();
    await addIssue();
    expect((await setMode('import')).errors).toHaveLength(1);
    expect(cards()).toHaveLength(0);

    const bound = app.ctx.repos.projectRepos.listByProject(
      app.ctx.repos.projects.list()[0]!.id,
    )[0]!;
    app.ctx.repos.projectRepos.update(bound.id, { connection_id: second.id });
    expect(await service.sync()).toMatchObject({ errors: [], imported: 1 });
  });
});

describe('with a connection', () => {
  beforeEach(async () => {
    await connect();
    await addRepo();
  });

  test('a failing host is reported without the token and the next pass recovers', async () => {
    await addIssue();
    const list = provider.listIssues;
    provider.listIssues = async () => {
      throw new ProviderError('network', 'GitHub ist nicht erreichbar.');
    };
    const logged: string[] = [];
    service.log = (message) => logged.push(message);
    const result = await setMode('import');
    expect(result.errors).toEqual(['octo/demo: GitHub ist nicht erreichbar.']);
    expect(result.paused_until).toBeNull();
    expect(logged).toContain('Issue-Abgleich fehlgeschlagen');

    provider.listIssues = list;
    expect(await service.sync()).toMatchObject({ imported: 1, errors: [] });
  });

  test('a rate limit without a time pauses for a minute', async () => {
    const start = Date.parse('2026-12-17T10:00:00Z');
    service.now = () => start;
    provider.listIssues = async () => {
      throw new ProviderError('rate_limited', 'Limit.', 429);
    };
    const result = await setMode('import');
    expect(result.paused_until).toBe(new Date(start + 60_000).toISOString());
    service.close();
  });

  test('requests for the same filter share one pass', async () => {
    await setMode('import');
    const first = service.sync();
    expect(service.sync()).toBe(first);
    expect(service.sync({ repo })).not.toBe(first);
    await first;
    await service.sync({ repo });
  });

  test('a filter for another repository or project reads nothing', async () => {
    await setMode('import');
    await addIssue();
    expect((await service.sync({ repo: { owner: 'octo', name: 'other' } })).imported).toBe(0);
    expect((await service.sync({ projectId: 'unknown' })).imported).toBe(0);
    expect((await service.sync({ repo: { owner: 'OCTO', name: 'Demo' } })).imported).toBe(1);
  });

  test('an archived project is left alone', async () => {
    await setMode('import');
    await addIssue();
    app.ctx.repos.projects.update(app.ctx.repos.projects.list()[0]!.id, { archived: true });
    expect((await service.sync()).imported).toBe(0);
    expect(service.summary()).toEqual({ truncated: false, paused_until: null });
  });

  test('a title of spaces becomes the issue number, a long one is cut', async () => {
    await addIssue('   ');
    await addIssue('x'.repeat(400));
    await setMode('import');
    expect(
      cards()
        .map((c) => c.title)
        .sort(),
    ).toEqual(['Issue #1', 'x'.repeat(300)].sort());
  });

  test('without ideas and to-do columns the first quiet column takes the issue', async () => {
    const project = app.ctx.repos.projects.list()[0]!;
    for (const c of app.ctx.repos.columns.listByProject(project.id)) {
      if (c.role === 'backlog' || c.role === 'todo') {
        app.ctx.repos.columns.update(c.id, { role: 'review' });
      }
    }
    await addIssue();
    await setMode('import');
    expect(cards()).toHaveLength(1);
    const target = app.ctx.repos.columns.get(card().column_id)!;
    expect(target.trigger?.on_enter).not.toBe('start_run');
  });

  test('an unchanged answer (304) does nothing', async () => {
    await setMode('import');
    await addIssue();
    provider.syncIssues = async () => page({ notModified: true });
    expect(await service.sync()).toMatchObject({ imported: 0, errors: [], truncated: [] });
    expect(cards()).toHaveLength(0);
  });

  test('a cut list without a next page counts as finished', async () => {
    await setMode('import');
    provider.syncIssues = async () => page({ truncated: true, nextPage: null });
    expect((await service.sync()).truncated).toEqual([]);
  });
});

describe('two-way edges', () => {
  beforeEach(async () => {
    await connect();
    await addRepo();
    await addIssue();
    await setMode('two_way');
  });

  test('the same change on both sides is not a conflict', async () => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'gleich', body: 'auch' });
    Object.assign(issue(), { title: 'gleich', body: 'auch', state: 'closed' });
    await call('POST', `/api/cards/${card().id}/move`, { column_id: column('done').id });
    let writes = 0;
    const update = provider.updateIssue;
    provider.updateIssue = async (...args) => {
      writes++;
      return update(...args);
    };
    await service.sync();
    await service.sync();
    expect(writes).toBe(0);
    expect(
      app.ctx.repos.cardEvents.listByCard(card().id).filter((e) => e.type === 'issue_conflict'),
    ).toHaveLength(0);
  });

  test('a status changed on both sides keeps the later one', async () => {
    await call('POST', `/api/cards/${card().id}/move`, { column_id: column('done').id });
    await service.sync();
    expect(issue().state).toBe('closed');
    // Both move on: reopened here, the issue stays closed but with new text.
    await call('POST', `/api/cards/${card().id}/move`, { column_id: column('todo').id });
    Object.assign(issue(), { body: 'neu dort', updated_at: new Date().toISOString() });
    await service.sync();
    expect(issue().state).toBe('open');
    expect(card().body).toBe('neu dort');
  });

  test('a failed push changes nothing here and is repeated', async () => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'hier' });
    const update = provider.updateIssue;
    provider.updateIssue = async () => {
      throw new ProviderError('forbidden', 'Keine Schreibrechte.', 403);
    };
    expect((await service.sync()).errors).toEqual(['octo/demo: Keine Schreibrechte.']);
    expect(issue().title).toBe('Fehler');
    expect(card().title).toBe('hier');
    provider.updateIssue = update;
    expect((await service.sync()).errors).toEqual([]);
    expect(issue().title).toBe('hier');
  });

  test('a comment that could not be posted is sent once by the next pass', async () => {
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'eins' });
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'zwei' });
    const post = provider.commentIssue;
    let attempts = 0;
    provider.commentIssue = async (...args) => {
      if (++attempts === 2) throw new ProviderError('network', 'weg');
      return post(...args);
    };
    expect((await service.sync()).errors).toHaveLength(1);
    expect((await service.sync()).errors).toEqual([]);
    expect(issue().comments.map((c) => c.body)).toEqual(['eins', 'zwei']);
  });

  test('a host without comment listing mirrors no comments', async () => {
    delete provider.listIssueComments;
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'bleibt hier' });
    await service.sync();
    expect(issue().comments).toEqual([]);
    expect(comments()).toEqual(['bleibt hier']);
  });

  test('a host that does not return the posted comment still posts it once', async () => {
    let posted = 0;
    provider.commentIssue = async () => {
      posted++;
    };
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'x' });
    await service.sync();
    await service.sync();
    expect(posted).toBe(1);
  });

  test('new text withdraws a start that is still waiting', async () => {
    app.ctx.repos.jobs.create({
      type: TRIGGER_JOB,
      payload: { card_id: card().id },
      run_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    issue().body = 'fremd';
    await service.sync();
    expect(app.ctx.repos.jobs.listByType(TRIGGER_JOB)).toHaveLength(0);
    expect(comments().join()).toContain('Der wartende Start wurde zurückgenommen');
  });

  test('a card that is edited while the issue is written keeps the newer local text', async () => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'mein Titel' });
    issue().body = 'dort geändert';
    const update = provider.updateIssue;
    provider.updateIssue = async (...args) => {
      app.ctx.repos.cards.update(card().id, { body: 'währenddessen' });
      return update(...args);
    };
    await service.sync();
    expect(card().body).toBe('währenddessen');
  });

  test('a card archived while the issue is written is not touched any more', async () => {
    await call('PATCH', `/api/cards/${card().id}`, { title: 'mein Titel' });
    issue().body = 'dort geändert';
    const update = provider.updateIssue;
    provider.updateIssue = async (...args) => {
      app.ctx.repos.cards.update(card().id, { archived: true });
      return update(...args);
    };
    await service.sync();
    expect(app.ctx.repos.cards.get(card().id)!.body).toBe('Text');
  });

  test('switching the mirror off and on again does not publish what was written meanwhile', async () => {
    await setMode('off');
    await call('POST', `/api/cards/${card().id}/comments`, { body: 'privat' });
    await setMode('two_way');
    await service.sync();
    expect(issue().comments).toEqual([]);
  });

  test('a linked card without sync state adopts both sides as they are', async () => {
    const row = app.ctx.repos.settings.findByKey(`issue_sync.${card().id}`)!;
    app.ctx.repos.settings.setValue(row.key, null);
    issue().title = 'dort';
    await service.sync();
    expect(card().title).toBe('Fehler');
    expect(issue().title).toBe('dort');
    issue().title = 'danach';
    await service.sync();
    expect(card().title).toBe('danach');
  });
});

describe('two-way with incremental listing', () => {
  let asked: (string | undefined)[];

  beforeEach(async () => {
    await connect();
    await addRepo();
    await addIssue();
    await setMode('two_way');
    asked = [];
    provider.syncIssues = async (target, options = {}) => {
      asked.push(options.since);
      const issues = await provider.listIssues(target, { state: 'all' });
      return page({ issues, loaded: issues.length });
    };
    await service.sync();
    await service.sync();
  });

  /** Whether the next pass reads everything again instead of only what changed there. */
  const readsAll = async () => {
    await service.sync();
    return asked.at(-1) === undefined;
  };

  test('without local changes only the changes of the host are read', async () => {
    expect(await readsAll()).toBe(false);
  });

  test.each<[string, () => Promise<unknown>]>([
    ['title', () => call('PATCH', `/api/cards/${card().id}`, { title: 'neu' })],
    ['text', () => call('PATCH', `/api/cards/${card().id}`, { body: 'neu' })],
    [
      'status',
      () => call('POST', `/api/cards/${card().id}/move`, { column_id: column('done').id }),
    ],
    ['comment', () => call('POST', `/api/cards/${card().id}/comments`, { body: 'neu' })],
  ])('a local %s waiting to be sent forces a full read', async (_name, change) => {
    await change();
    expect(await readsAll()).toBe(true);
    // Sent: the following pass is incremental again.
    await service.sync();
    expect(await readsAll()).toBe(false);
  });

  test('an archived card never forces a full read', async () => {
    app.ctx.repos.cards.update(card().id, { title: 'nur hier', archived: true });
    expect(await readsAll()).toBe(false);
  });
});

describe('links made in other ways', () => {
  beforeEach(async () => {
    await connect();
    await addRepo();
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
    [
      'an engine card',
      { provider: 'sync', type: 'git-issues', id: '1', external_board_id: 'octo/demo' },
    ],
    ['a link without address', { provider: 'github', type: 'issue', id: 'Octo/Demo#1' }],
    [
      'an address that differs from the id',
      { provider: 'github', type: 'issue', id: 'x', url: 'https://github.com/octo/demo/issues/1' },
    ],
  ])('%s prevents a second import', async (_name, ref) => {
    await linked(ref);
    await setMode('import');
    expect(cards()).toHaveLength(1);
  });

  test.each([
    ['an engine card without board', { provider: 'sync', type: 'git-issues', id: '1' }],
    [
      'an engine card with a foreign id',
      { provider: 'sync', type: 'git-issues', id: 'a', external_board_id: 'octo/demo' },
    ],
    ['another kind of reference', { provider: 'github', type: 'pull_request', id: 'octo/demo#1' }],
  ])('%s does not count as a link', async (_name, ref) => {
    await linked(ref);
    await setMode('import');
    expect(cards()).toHaveLength(2);
  });
});

describe('importing one chosen issue', () => {
  beforeEach(async () => {
    await connect();
    await addRepo();
  });

  test('needs a repository bound to a connection', async () => {
    const project = app.ctx.repos.projects.list()[0]!;
    const bound = app.ctx.repos.projectRepos.listByProject(project.id)[0]!;
    const found = await addIssue();
    expect(() =>
      service.importSelected(project, { ...bound, connection_id: null }, found, 'owner' as never),
    ).toThrow('Repository nicht verbunden.');
    expect(cards()).toHaveLength(0);
  });
});

describe('together with the sync engine', () => {
  const empty: SyncResult = { imported: 0, errors: [], truncated: [], paused_until: null };

  test('adds up both parts of a pass and takes the earlier pause', async () => {
    await connect();
    await addRepo();
    const early = '2027-01-01T00:00:00.000Z';
    service.engineSync = async () => ({
      imported: 2,
      errors: ['aus der Engine'],
      truncated: [{ repo: 'a/b', count: 5 }],
      paused_until: early,
    });
    service.owns = () => true;
    await addIssue();
    const result = await setMode('import');
    expect(result).toEqual({
      imported: 2,
      errors: ['aus der Engine'],
      truncated: [{ repo: 'a/b', count: 5 }],
      paused_until: early,
    });
    // The repository belongs to the engine.
    expect(cards()).toHaveLength(0);
    service.engineSync = async () => empty;
    expect(await service.sync()).toEqual(empty);
  });

  test('the summary merges cut lists and the earliest pause', () => {
    service.engineSummary = () => ({ truncated: true, paused_until: '2027-01-02T00:00:00.000Z' });
    expect(service.summary()).toEqual({
      truncated: true,
      paused_until: '2027-01-02T00:00:00.000Z',
    });
    service.engineSummary = () => ({ truncated: false, paused_until: null });
    expect(service.summary()).toEqual({ truncated: false, paused_until: null });
  });
});

test('overlapping pages bind each issue ID once, identical titles remain separate', async () => {
  await connect();
  await addRepo();
  await addIssue();
  await addIssue();
  provider.syncIssues = async () =>
    page({ issues: [issue(), { ...issue() }, provider.issues[1]!], loaded: 3 });
  await setMode('import');
  expect(
    cards()
      .map((c) => c.external_ref?.id)
      .sort(),
  ).toEqual(['octo/demo#1', 'octo/demo#2']);
});

test('withdrawing the write direction during the read blocks an old push', async () => {
  await connect();
  await addRepo();
  await addIssue();
  await setMode('two_way');
  await call('PATCH', '/api/cards/' + card().id, { body: 'local change' });
  provider.syncIssues = async () => {
    const project = app.ctx.repos.projects.list()[0]!;
    app.ctx.repos.projects.update(project.id, {
      defaults: { ...project.defaults, issue_sync: 'import' },
    });
    return page({ issues: [issue()], loaded: 1 });
  };
  const result = await service.sync();
  expect(result.errors.join(' ')).toContain('Freigabe');
  expect(issue().body).toBe('Text');
  expect(card().body).toBe('local change');
});
