/**
 * A "new project" card from the move to the filled board: server, embedded runner, fake executor
 * and a fake provider whose repositories are bare folders.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeProvider, type FakeGitProvider } from '@werkbank/providers';
import {
  createFakeExecutor,
  createPublishStep,
  type FakeScript,
  type RunnerAgent,
} from '@werkbank/runner-core';
import { createSandbox, git, type Sandbox } from '@werkbank/runner-core/testing/git';
import { gitService } from '../git/service.ts';
import { startEmbeddedRunner } from '../runners/embedded.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { readState } from './state.ts';

const PLAN = [
  'Stack: TypeScript.',
  '```md',
  '# CLAUDE.md',
  '## Erste Karten',
  '- nicht diese',
  '```',
  '## Erste Karten',
  '- Login: Anmeldung bauen',
  '- **Export**',
].join('\n');

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
let provider: FakeGitProvider;
let agent: RunnerAgent | null;
let created: string[];

beforeEach(async () => {
  box = createSandbox();
  agent = null;
  created = [];
  app = await createTestApp({ WERKBANK_DATA: join(box.root, 'server') });
  await app.ready();
  cookies = await loginOwner(app);
  provider = createFakeProvider();
  const create = provider.createRepo;
  provider.createRepo = async (options) => {
    const bare = join(box.root, `${options.name}.git`);
    if (existsSync(bare)) throw new Error('name already exists on this account');
    git(box.root, 'init', '--quiet', '--bare', '--initial-branch=main', bare);
    created.push(bare);
    const info = await create(options);
    return { ...info, clone_url: bare };
  };
  gitService(app.ctx).setProviderFactory(() => provider);
});

afterEach(async () => {
  await agent?.stop();
  await app.close();
  box.remove();
});

async function api(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

async function setup(script: FakeScript, fields: object = {}) {
  await api('POST', '/api/connections', {
    type: 'github',
    name: 'GitHub',
    secret: 'github_pat_test_value',
  });
  const { columns } = await api('POST', '/api/projects', { slug: 'ideen', name: 'Ideen' });
  const column = (role: string) => columns.find((c: { role: string }) => c.role === role).id;
  const { card } = await api('POST', '/api/projects/ideen/cards', {
    column_id: column('backlog'),
    title: 'Neue App',
    body: `Eine App.\n\n\`\`\`werkbank-fake\n${JSON.stringify(script)}\n\`\`\``,
    kind: 'new_project',
    fields: { name: 'sandbox-app', ...fields },
    // The gate comes regardless of the level.
    agent_config: { executor: 'fake', approval_level: 'none' },
  });
  const root = join(box.root, 'projects');
  agent = await startEmbeddedRunner(app, {
    executors: [createFakeExecutor()],
    log: () => {},
    heartbeatMs: 30,
    afterRun: createPublishStep({
      providerFor: () => provider,
      hooks: {
        projects_root: root,
        hooks: [
          {
            name: 'merken',
            command: ['sh', '-c', 'printf "%s" "$1" > "$2.hook"', 'sh', '{name}', '{path}'],
          },
        ],
      },
    }),
  });
  await api('POST', `/api/cards/${card.id}/move`, { column_id: column('running') });
  return { card, root };
}

const runsOf = (id: string) => app.ctx.repos.runs.listByCard(id);
const roleOf = (id: string) =>
  app.ctx.repos.columns.get(app.ctx.repos.cards.get(id)!.column_id)!.role;
const until = (check: () => unknown) =>
  expect.poll(check, { timeout: 15_000, interval: 20 }).toBeTruthy();
const pending = () => app.ctx.repos.approvals.listPending()[0];

const decide = (decision: 'approved' | 'rejected') =>
  api('POST', `/api/approvals/${pending()!.id}/decision`, {
    decision,
    hash: pending()!.request.hash,
  });

const script: FakeScript = {
  steps: [{ write: 'README.md', content: 'Neu\n' }],
  outcome: { result: { summary: PLAN } },
};

describe('new project', () => {
  test('plan, approval, repository, first commit, board and hooks', async () => {
    const { card, root } = await setup(script);
    await until(pending);
    expect(created).toEqual([]);
    expect(pending()).toMatchObject({
      kind: 'create_repo',
      request: {
        details: { Repository: '(Konto des Tokens)/sandbox-app', Sichtbarkeit: 'privat' },
      },
    });
    expect(roleOf(card.id)).toBe('waiting');

    await decide('approved');
    await until(() => runsOf(card.id)[1]?.status === 'succeeded');
    await until(() => readState(app.ctx, card.id)?.done);

    const [bare] = created;
    expect(git(bare!, 'ls-tree', '--name-only', 'main')).toBe('README.md');
    expect(provider.pulls).toHaveLength(0);
    expect(provider.repos.get('me/sandbox-app')?.private).toBe(true);
    expect(roleOf(card.id)).toBe('done');
    expect(git(join(root, 'sandbox-app'), 'log', '--format=%s')).not.toBe('');
    await until(() => existsSync(join(root, 'sandbox-app.hook')));

    const project = app.ctx.repos.projects.findBySlug('sandbox-app')!;
    const titles = app.ctx.repos.cards.listByProject(project.id).map((c) => c.title);
    expect(titles.sort()).toEqual(['Export', 'Login']);
    expect(app.ctx.repos.projectRepos.listByProject(project.id)).toMatchObject([
      { name: 'sandbox-app', primary: true },
    ]);
    // The card keeps no branch of the other repository.
    expect(app.ctx.repos.cards.get(card.id)!.branch).toBeNull();
  });

  test('a rejection creates nothing', async () => {
    const { card } = await setup(script);
    await until(pending);
    await decide('rejected');
    expect(created).toEqual([]);
    expect(runsOf(card.id)[0]!.status).toBe('cancelled');
    expect(app.ctx.repos.projects.findBySlug('sandbox-app')).toBeUndefined();
  });

  test('an existing repository is never adopted', async () => {
    const { card } = await setup(script);
    await until(pending);
    git(box.root, 'init', '--quiet', '--bare', join(box.root, 'sandbox-app.git'));
    await decide('approved');
    await until(() => runsOf(card.id)[0]!.status === 'failed');
    expect(readState(app.ctx, card.id)).toBeNull();
    expect(runsOf(card.id)).toHaveLength(1);
    // The standard board has no column for failures: the card stays where it waited.
    expect(roleOf(card.id)).toBe('waiting');
  });

  test('a repository that got commits meanwhile is only touched by pull request', async () => {
    const { card } = await setup(script);
    await until(pending);
    const create = provider.createRepo;
    provider.createRepo = async (options) => {
      const info = await create(options);
      git(box.seed, 'push', '--quiet', info.clone_url, 'main');
      return info;
    };
    await decide('approved');
    await until(() => runsOf(card.id)[1]?.status === 'succeeded');
    const [bare] = created;
    expect(git(bare!, 'show', 'main:README.md')).toBe('Demo');
    expect(provider.pulls).toHaveLength(1);
    await until(() => roleOf(card.id) === 'review');
  });

  test('keeps the defaults of the workspace', async () => {
    const saved = await api('PUT', '/api/new-project-settings', { owner: 'acme' });
    expect(saved).toEqual({ connection_id: null, owner: 'acme', private: true });
    expect(await api('GET', '/api/new-project-settings')).toEqual(saved);
  });
});
