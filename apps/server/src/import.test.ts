/** Import assistant with server, embedded runner, fake executor and fake provider together. */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeProvider } from '@runlane/providers';
import { createFakeExecutor, type RunnerAgent } from '@runlane/runner-core';
import { createSandbox, git, type Sandbox } from '@runlane/runner-core/testing/git';
import { importKind, parseProposal, proposedColumns } from './import/proposal.ts';
import { importService, type ImportView } from './import/service.ts';
import { clusterByName, parseGithubRepo, slugify } from './import/sources.ts';
import type { ImportRepo } from './import/types.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
let agent: RunnerAgent;
const provider = createFakeProvider();

beforeEach(async () => {
  box = createSandbox();
  app = await createTestApp({ RUNLANE_DATA: join(box.root, 'server') });
  await app.ready();
  cookies = await loginOwner(app);
  importService(app.ctx).setProviderFactory(() => provider);
  provider.repos.clear();
  provider.issues.length = 0;
  agent = await startEmbeddedRunner(app, {
    executors: [createFakeExecutor()],
    projectsRoot: box.root,
    log: () => {},
    heartbeatMs: 30,
    cancelGraceMs: 500,
  });
});

afterEach(async () => {
  await agent.stop();
  await app.close();
  box.remove();
});

async function api(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, status = 0) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  if (status) expect(response.statusCode, response.body).toBe(status);
  else expect(response.statusCode, response.body).toBeLessThan(300);
  return response.statusCode === 204 ? null : response.json();
}

const PROPOSAL = {
  summary: 'Ein Demo-Projekt.',
  stack: ['TypeScript'],
  test_command: 'npm test',
  setup_command: null,
  columns: [],
  cards: [
    {
      title: 'README ausbauen',
      body: 'Mehr schreiben.',
      kind: 'code',
      priority: 'hoch',
      labels: ['doku'],
      source: 'README.md',
      evidence: 'Demo',
    },
    { title: 'Absturz beheben', body: '', source: 'issue #1', evidence: 'stürzt ab' },
    { title: 'Ohne Quelle', body: '', source: '' },
  ],
  rules: 'Tests zuerst.',
  warnings: [],
};

/** The fake executor reads its script from the owner's notes in the prompt. */
const hint = (summary: unknown, steps: object[] = []) =>
  `\`\`\`runlane-fake\n${JSON.stringify({
    steps,
    outcome: {
      result: { summary: `\`\`\`json\n${JSON.stringify(summary)}\n\`\`\`` },
      usage: { cost_usd: 0.02 },
    },
  })}\n\`\`\``;

const view = async (id: string): Promise<ImportView> =>
  (await api('GET', `/api/imports/${id}`)).import;

async function settled(id: string): Promise<ImportView> {
  await expect
    .poll(async () => (await view(id)).tasks.every((t) => ['done', 'failed'].includes(t.status)), {
      timeout: 15_000,
      interval: 50,
    })
    .toBe(true);
  return view(id);
}

const runnerId = () => app.ctx.repos.runners.list()[0]!.id;

async function scanned(): Promise<ImportRepo[]> {
  await expect.poll(() => app.ctx.repos.runners.list()[0]?.status).toBe('online');
  const { repos } = await api('POST', '/api/import/scan', { runner_id: runnerId() });
  return repos.map((r: { repo: ImportRepo }) => r.repo);
}

const applyBody = (current: ImportView, patch: object = {}) => ({
  groups: current.groups.map((g, i) => ({
    id: g.id,
    name: g.name,
    slug: g.slug,
    cards: current.previews[i]!.cards.map((c) => c.key),
    rules: current.previews[i]!.rules,
    ...patch,
  })),
});

describe('local folders', () => {
  test('scan, analyse read-only, preview, apply and import again', async () => {
    const repos = await scanned();
    expect(repos).toHaveLength(1);
    expect(repos[0]).toMatchObject({ provider: 'local', name: 'seed', default_branch: 'main' });

    let current: ImportView = (await api('POST', '/api/imports', { repos }, 201)).import;
    expect(current.groups).toMatchObject([{ name: 'seed', slug: 'seed', project_id: null }]);
    await api('POST', `/api/imports/${current.id}/analyze`, {
      executor: 'fake',
      // Even an agent that writes must not get anything out of a read-only run.
      hint: hint(PROPOSAL, [{ write: 'unerlaubt.txt', content: 'x' }]),
    });
    current = await settled(current.id);
    expect(current.tasks[0]).toMatchObject({ status: 'done', error: null, cost_usd: 0.02 });

    const preview = current.previews[0]!;
    expect(preview.cards.map((c) => c.title)).toEqual(['README ausbauen', 'Absturz beheben']);
    expect(preview.columns.map((c) => c.name)).toContain('Wartet auf dich');
    expect(preview.warnings.join()).toContain('1 Karten');

    // Nothing was pushed and the worktree is gone.
    expect(git(box.remote, 'branch', '--list')).toBe('* main');
    const worktrees = join(box.root, 'server', 'worktrees');
    await expect.poll(() => (existsSync(worktrees) ? readdirSync(worktrees) : [])).toEqual([]);
    expect(app.ctx.repos.projects.list()).toEqual([]);
    expect(app.ctx.repos.runs.list()).toEqual([]);

    // Commands only count if the owner sends them.
    const done = (await api('POST', `/api/imports/${current.id}/apply`, applyBody(current))).import;
    expect(done.applied).toEqual({ [current.groups[0]!.id]: 'seed' });
    const board = await api('GET', '/api/projects/seed/board');
    expect(board.project).toMatchObject({ rules: 'Tests zuerst.', defaults: {} });
    expect(board.repos).toMatchObject([{ provider: 'local', primary: true }]);
    expect(board.repos[0].local_path).toBe(box.seed);
    expect(board.cards).toHaveLength(2);
    const backlog = board.columns.find((c: { role: string }) => c.role === 'backlog').id;
    expect(board.cards.every((c: { column_id: string }) => c.column_id === backlog)).toBe(true);
    expect(board.cards[0].external_ref).toMatchObject({ provider: 'import', source: 'README.md' });
    expect(board.cards[0].body).toContain('Quelle: README.md');
    await api('POST', `/api/imports/${current.id}/apply`, applyBody(current), 409);

    // Again: the repository is known, only new work is proposed.
    const second = await scanned();
    current = (await api('POST', '/api/imports', { repos: second }, 201)).import;
    expect(current.groups[0]).toMatchObject({ project_id: board.project.id, slug: 'seed' });
    const fresh = {
      ...PROPOSAL,
      cards: [...PROPOSAL.cards, { title: 'Neu', source: 'CHANGELOG.md', body: '' }],
    };
    await api('POST', `/api/imports/${current.id}/analyze`, {
      executor: 'fake',
      hint: hint(fresh),
    });
    current = await settled(current.id);
    expect(current.previews[0]!.cards.map((c) => c.title)).toEqual(['Neu']);
    expect(current.previews[0]!.known_cards).toBe(2);
    await api('POST', `/api/imports/${current.id}/apply`, applyBody(current));
    expect((await api('GET', '/api/projects/seed/board')).cards).toHaveLength(3);
    expect(app.ctx.repos.projects.list()).toHaveLength(1);
  });

  test('a shortened title keeps the original in the description', async () => {
    const repos = await scanned();
    const { id } = (await api('POST', '/api/imports', { repos }, 201)).import;
    const long = 'Sehr ausführliche Überschrift aus einer Aufgabenliste '.repeat(3).trim();
    await api('POST', `/api/imports/${id}/analyze`, {
      executor: 'fake',
      hint: hint({
        summary: 'x',
        cards: [{ title: long, source: 'TODO', body: 'Details' }],
      }),
    });
    const current = await settled(id);
    const key = current.previews[0]!.cards[0]!.key;
    await api(
      'POST',
      `/api/imports/${id}/apply`,
      applyBody(current, { titles: { [key]: 'Kurz' } }),
    );
    const { cards } = await api('GET', '/api/projects/seed/cards');
    expect(cards[0].title).toBe('Kurz');
    expect(cards[0].body).toContain('Originaltitel: ' + long);
    expect(cards[0].body).toContain('Details');
  });

  test('corrects the kind of repository work and takes over the choice of the owner', async () => {
    const repos = await scanned();
    const { id } = (await api('POST', '/api/imports', { repos }, 201)).import;
    await api('POST', `/api/imports/${id}/analyze`, {
      executor: 'fake',
      hint: hint({
        summary: 'x',
        cards: [
          { title: 'README ergänzen', source: 'README.md', kind: 'action' },
          { title: 'Anbieter vergleichen', source: 'TODO', kind: 'research' },
        ],
      }),
    });
    const current = await settled(id);
    const cards = current.previews[0]!.cards;
    expect(cards.map((c) => c.kind)).toEqual(['code', 'research']);
    const body = applyBody(current);
    await api('POST', `/api/imports/${id}/apply`, {
      ...body,
      groups: body.groups.map((g) => ({ ...g, kinds: { [cards[1]!.key]: 'action' } })),
    });
    const board = await api('GET', '/api/projects/seed/board');
    expect(board.cards.map((c: { kind: string }) => c.kind)).toEqual(['code', 'action']);
  });

  test('an unusable answer fails the analysis, a retry can succeed', async () => {
    const repos = await scanned();
    const { id } = (await api('POST', '/api/imports', { repos }, 201)).import;
    await api('POST', `/api/imports/${id}/analyze`, { executor: 'fake', hint: hint('nur Text') });
    let current = await settled(id);
    expect(current.tasks[0]!.status).toBe('failed');
    expect(current.previews[0]!.cards).toEqual([]);
    await api('POST', `/api/imports/${id}/analyze`, { executor: 'fake', hint: hint(PROPOSAL) });
    current = await settled(id);
    expect(current.tasks).toHaveLength(1);
    expect(current.tasks[0]!.status).toBe('done');
  });

  test('a lost analysis is queued again once', async () => {
    const repos = await scanned();
    const { id } = (await api('POST', '/api/imports', { repos }, 201)).import;
    await api('POST', `/api/imports/${id}/analyze`, {
      executor: 'fake',
      hint: hint(PROPOSAL, [{ sleep_ms: 60_000 }]),
    });
    await expect.poll(async () => (await view(id)).tasks[0]!.status).toBe('running');
    const service = importService(app.ctx);
    service.runnerLost(runnerId());
    expect((await view(id)).tasks[0]!.status).toBe('queued');
    await api('GET', `/api/imports/${id}`);
    await app.inject({ method: 'DELETE', url: `/api/imports/${id}`, cookies });
    await api('GET', `/api/imports/${id}`, undefined, 404);
  });
});

describe('GitHub', () => {
  let connection: string;

  beforeEach(async () => {
    const created = await api(
      'POST',
      '/api/connections',
      { type: 'github', name: 'GitHub', secret: 'ghp_not_a_real_token_123' },
      201,
    );
    connection = created.connection.id;
    for (const name of ['food', 'food-app', 'other']) provider.addRepo({ owner: 'me', name });
    provider.repos.get('me/other')!.archived = true;
  });

  test('lists repositories and resolves a list of names and addresses', async () => {
    const { repos } = await api('GET', `/api/import/repos?connection_id=${connection}`);
    expect(repos.map((r: { repo: ImportRepo }) => r.repo.key)).toEqual([
      'github:me/food',
      'github:me/food-app',
      'github:me/other',
    ]);
    expect(repos[2]).toMatchObject({ archived: true, imported: null });

    const resolved = await api('POST', '/api/import/resolve', {
      connection_id: connection,
      text: 'me/food\nhttps://github.com/me/food-app.git, me/missing https://x:y@gitlab.com/a/b',
    });
    expect(resolved.repos.map((r: ImportRepo) => r.name)).toEqual(['food', 'food-app']);
    expect(resolved.errors).toEqual([
      { entry: 'me/missing', reason: 'not_found' },
      { entry: 'https://gitlab.com/a/b', reason: 'unsupported' },
    ]);
  });

  test('groups related repositories, lets the agent and the owner change that', async () => {
    const { repos } = await api('GET', `/api/import/repos?connection_id=${connection}`);
    let current: ImportView = (
      await api(
        'POST',
        '/api/imports',
        { repos: repos.map((r: { repo: ImportRepo }) => r.repo) },
        201,
      )
    ).import;
    expect(current.groups.map((g) => [g.name, g.repo_keys.length])).toEqual([
      ['food', 2],
      ['other', 1],
    ]);

    const keys = current.repos.map((r) => r.key);
    await api('POST', `/api/imports/${current.id}/suggest-groups`, {
      executor: 'fake',
      hint: hint({ groups: [{ name: 'Alles', repos: keys.slice(0, 2).concat('github:no/pe') }] }),
    });
    current = await settled(current.id);
    expect(current.groups.map((g) => g.name)).toEqual(['Alles', 'other']);

    current = (
      await api('PATCH', `/api/imports/${current.id}`, {
        groups: keys.map((key, i) => ({ name: `P${i}`, repo_keys: [key] })),
      })
    ).import;
    expect(current.groups).toHaveLength(3);
    await api(
      'PATCH',
      `/api/imports/${current.id}`,
      { groups: [{ name: 'x', repo_keys: ['github:no/pe'] }] },
      400,
    );
  });

  test('tells the agent the issues and links the cards to them', async () => {
    await provider.createIssue({ owner: 'me', name: 'food' }, { title: 'App stürzt ab' });
    // A local clone whose remote is the sandbox stands in for the clone from GitHub.
    await expect.poll(() => app.ctx.repos.runners.list()[0]?.status).toBe('online');
    const repo = {
      provider: 'github',
      owner: 'me',
      name: 'food',
      connection_id: connection,
      local_path: box.seed,
      runner_id: runnerId(),
    };
    let current: ImportView = (await api('POST', '/api/imports', { repos: [repo] }, 201)).import;
    await api('POST', `/api/imports/${current.id}/analyze`, {
      executor: 'fake',
      hint: hint(PROPOSAL),
    });
    const stored = app.ctx.repos.jobs.listByType('import')[0]!.payload as unknown as ImportView;
    expect(stored.tasks[0]!.prompt).toContain('#1 App stürzt ab');
    current = await settled(current.id);
    expect(current.previews[0]!.cards[1]).toMatchObject({ key: 'github:me/food#1' });
    await api(
      'POST',
      `/api/imports/${current.id}/apply`,
      applyBody(current, { test_command: 'npm test' }),
    );
    const board = await api('GET', '/api/projects/food/board');
    expect(board.project.defaults).toEqual({ test_command: 'npm test' });
    expect(board.cards[1].external_ref).toMatchObject({
      provider: 'github',
      type: 'issue',
      url: 'https://example.org/me/food/issues/1',
    });
  });
});

describe('rules', () => {
  test('keeps action and research only for work outside of the repository', () => {
    const kind = (proposed: 'code' | 'research' | 'action', title: string, body = '') =>
      importKind({ kind: proposed, title, body });
    expect(kind('action', 'Einladung an die Tester verschicken')).toBe('action');
    expect(kind('action', 'Termin für das Release eintragen')).toBe('action');
    expect(kind('research', 'Anbieter für Push-Dienste vergleichen')).toBe('research');
    expect(kind('action', 'Tests reparieren')).toBe('code');
    expect(kind('action', 'Versand von E-Mails implementieren')).toBe('code');
    expect(kind('action', 'Lizenz ergänzen')).toBe('code');
    expect(kind('research', 'Prüfen, warum der Build scheitert')).toBe('code');
    expect(kind('research', 'Alternativen zu `lodash` vergleichen', 'in src/util.ts')).toBe('code');
    expect(kind('code', 'Einladung verschicken')).toBe('code');
  });

  test('reads GitHub addresses, groups by base name, builds slugs', () => {
    expect(parseGithubRepo('git@github.com:me/a.b.git')).toEqual({ owner: 'me', name: 'a.b' });
    expect(parseGithubRepo('https://github.com/me/a/tree/main')).toEqual({
      owner: 'me',
      name: 'a',
    });
    expect(parseGithubRepo('me/..')).toBeNull();
    expect(parseGithubRepo('https://example.org/me/a')).toBeNull();
    const repo = (name: string) => ({ owner: 'me', name, key: name }) as ImportRepo;
    const clusters = clusterByName(['food-app', 'food', 'food-infra', 'radl'].map(repo));
    expect(clusters.map((c) => [c.name, c.repos.map((r) => r.name)])).toEqual([
      ['food', ['food', 'food-app', 'food-infra']],
      ['radl', ['radl']],
    ]);
    expect(slugify('3 Büro-Tools!', new Set(['buero-tools']))).toBe('buero-tools-2');
  });

  test('never takes automation from the agent and falls back to the standard columns', () => {
    const own = ['backlog', 'running', 'waiting', 'review', 'done'].map((role) => ({
      name: role.toUpperCase(),
      role,
      trigger: { on_enter: 'start_run', approval_level: 'none' },
    }));
    const proposal = parseProposal(JSON.stringify({ ...PROPOSAL, columns: own }));
    expect(proposal.columns.every((c) => c.trigger === null)).toBe(true);
    expect(proposedColumns(proposal)[0]!.name).toBe('BACKLOG');
    expect(proposedColumns({ ...proposal, columns: proposal.columns.slice(1) })[0]!.name).toBe(
      'Ideen',
    );
    expect(() => parseProposal('kein JSON')).toThrow();
  });
});
