/** Card movement, polling and webhook endpoint with the fake provider. */
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createFakeProvider, type FakeGitProvider } from '@runlane/providers';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { gitService, type GitService } from './service.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let provider: FakeGitProvider;
let service: GitService;
let tokens: string[];

const repo = { owner: 'octo', name: 'demo' };

async function post(url: string, payload: unknown = {}) {
  const response = await app.inject({ method: 'POST', url, cookies, payload: payload as object });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.statusCode === 204 ? null : response.json();
}

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  provider = createFakeProvider();
  service = gitService(app.ctx);
  // The throttle has its own test below.
  service.webhookThrottleMs = 0;
  tokens = [];
  service.setProviderFactory((token) => {
    tokens.push(token);
    return provider;
  });
});
afterEach(() => app.close());

async function setup() {
  const { connection } = await post('/api/connections', {
    type: 'github',
    name: 'GitHub',
    secret: 'github_pat_test_value',
  });
  const { columns } = await post('/api/projects', { slug: 'demo', name: 'Demo' });
  await post('/api/projects/demo/repos', { provider: 'github', ...repo });
  const running = columns.find((c: { role: string }) => c.role === 'running').id;
  const newCard = async () => {
    const { card } = await post('/api/projects/demo/cards', { column_id: running, title: 'X' });
    const pr = await provider.openPullRequest(repo, {
      head: `runlane/demo-${card.number}`,
      base: 'main',
      title: 'X',
      body: '',
    });
    // The fake's address has no github.com, only the path matters. The run service announces the
    // end of a run like this.
    app.ctx.events.publish({
      type: 'run.updated',
      project_id: null,
      data: {
        run: {
          id: 'run',
          card_id: card.id,
          status: 'succeeded',
          result: { summary: 's', pr_url: pr.url },
        },
      },
    });
    await expect.poll(() => stored(card.id).pr).toBeTruthy();
    return { id: card.id as string, pr };
  };
  return { connection, newCard };
}

const stored = (id: string) => app.ctx.repos.cards.get(id)!;
const role = (id: string) => app.ctx.repos.columns.get(stored(id).column_id)!.role;

describe('pull requests', () => {
  test('review shows only fresh project and PR bound local browser evidence', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    const url = pr.url.replace('example.org', 'github.com');
    const revision = 'b'.repeat(40);
    Object.assign(provider.pulls[0]!, { url, head_sha: revision });
    Object.assign(provider, { pullFiles: async () => [] });
    app.ctx.repos.cards.update(id, { pr: { ...stored(id).pr!, url } });
    const project = stored(id).project_id;
    const repository = app.ctx.repos.projectRepos.listByProject(project)[0]!.id;
    const root = await mkdtemp(join(tmpdir(), 'runlane-e03-'));
    const target = '/api/cards/' + id + '/pull-request/review';
    const get = async () => {
      const res = await app.inject({ method: 'GET', url: target, cookies });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      return res.json().browserCheck;
    };
    try {
      expect(await get()).toBeUndefined();
      app.ctx.config.browserEvidenceDir = root;
      const dir = join(root, project, repository, String(pr.number), revision, 'review');
      await mkdir(dir, { recursive: true });
      const image = await readFile(
        new URL('../../../../docs/media/workspace/de/home-390.png', import.meta.url),
      );
      const proof = {
        project,
        revision,
        attempt: 'review',
        profile: 'checkout',
        device: 'mobile',
        role: 'synthetic_test_account',
        source: 'local_preview',
        screenshot: 'preview.png',
        screenshotPhase: 'before_login',
        testedAt: new Date().toISOString(),
        status: 'passed',
        screenshotSha256: createHash('sha256').update(image).digest('hex'),
      };
      const save = async (patch: object) =>
        writeFile(join(dir, 'result.json'), JSON.stringify({ ...proof, ...patch }));
      await save({});
      await writeFile(join(dir, 'preview.png'), image);
      expect((await app.inject({ method: 'GET', url: target })).statusCode).toBe(401);
      const data = await get();
      expect(data.status).toBe('passed');
      expect(data.screenshot).toBe('data:image/png;base64,' + image.toString('base64'));
      for (const patch of [
        { testedAt: new Date(0).toISOString() },
        { revision: 'f'.repeat(40) },
        { project: repository },
        { screenshotSha256: '0'.repeat(64) },
      ]) {
        await save(patch);
        expect(await get()).toEqual({ status: 'unavailable' });
      }
      await save({ status: 'failed' });
      expect(await get()).toEqual({ status: 'failed' });
      await save({});
      if (process.platform !== 'win32') {
        await rm(join(dir, 'preview.png'));
        await symlink(join(dir, 'result.json'), join(dir, 'preview.png'));
        expect(await get()).toEqual({ status: 'unavailable' });
      }
      provider.pulls[0]!.head_sha = 'e'.repeat(40);
      expect(await get()).toEqual({ status: 'unavailable' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test('accepting a review checks the PR again and only completes the local card', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    const url = pr.url.replace('example.org', 'github.com');
    provider.pulls[0]!.url = url;
    app.ctx.repos.cards.update(id, { pr: { ...stored(id).pr!, url } });
    Object.assign(provider, {
      pullFiles: async () => [],
      mergePullRequest: async () => {
        throw new Error('must not merge');
      },
    });
    const state = (state: 'success' | 'pending') =>
      provider.setChecks(pr.head_sha, [{ name: 'CI', state, url: null }]);
    const accept = (sha = pr.head_sha, acceptance = '') =>
      app.inject({
        method: 'POST',
        url: `/api/cards/${id}/pull-request/accept`,
        cookies,
        payload: { url, sha, base: 'main', checks: 'success', acceptance },
      });
    state('pending');
    expect((await accept()).statusCode).toBe(409);
    state('success');
    expect((await accept('outdated')).statusCode).toBe(409);
    expect(role(id)).toBe('review');
    app.ctx.repos.cards.update(id, { acceptance: 'Neues Kriterium' });
    expect((await accept()).statusCode).toBe(409);
    const result = await accept(pr.head_sha, 'Neues Kriterium');
    expect(result.statusCode, result.body).toBe(204);
    expect(role(id)).toBe('done');
    expect(stored(id).pr?.state).toBe('open');
  });
  test('checks the host never started need green tests of the run for the same commit', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    const url = pr.url.replace('example.org', 'github.com');
    provider.pulls[0]!.url = url;
    app.ctx.repos.cards.update(id, { pr: { ...stored(id).pr!, url } });
    Object.assign(provider, { pullFiles: async () => [] });
    provider.setChecks(pr.head_sha, [{ name: 'CI', state: 'not_run', url: null }]);
    const accept = () =>
      app.inject({
        method: 'POST',
        url: `/api/cards/${id}/pull-request/accept`,
        cookies,
        payload: { url, sha: pr.head_sha, base: 'main', checks: 'not_run' },
      });
    let merges = 0;
    provider.mergePullRequest = async () => {
      merges++;
      provider.merge(pr.number);
    };
    const merge = (acceptance = '', extra = {}) =>
      app.inject({
        method: 'POST',
        url: `/api/cards/${id}/pull-request/merge`,
        cookies,
        payload: {
          url,
          sha: pr.head_sha,
          base: 'main',
          checks: 'not_run',
          method: 'squash',
          acceptance,
          ...extra,
        },
      });
    const run = app.ctx.repos.runs.create({
      card_id: id,
      status: 'succeeded',
      attempt: 1,
      executor: 'fake',
      prompt: '',
    });
    const tested = (passed: boolean, revision = pr.head_sha) =>
      app.ctx.repos.runs.update(run.id, {
        result: { summary: '', revision, tests: { command: 't', passed } },
      });
    tested(false);
    expect((await accept()).json().error.code).toBe('git.checks_required');
    expect((await merge()).json().error.code).toBe('git.checks_required');
    // The owner may take the decision without any green tests, but has to say so.
    const mergePullRequest = provider.mergePullRequest;
    provider.mergePullRequest = async () => {
      throw new Error('reached');
    };
    expect((await merge('', { unchecked: true })).json().error.code).toBe('git.merge_unknown');
    provider.mergePullRequest = mergePullRequest;
    tested(true, 'f'.repeat(40));
    expect((await accept()).statusCode).toBe(409);
    expect((await merge()).statusCode).toBe(409);
    tested(true);
    // Other criteria than the ones that were reviewed.
    expect((await merge('anders')).statusCode).toBe(409);
    expect(merges).toBe(0);
    expect((await accept()).statusCode).toBe(204);
    expect(role(id)).toBe('done');
    expect(stored(id).pr?.state).toBe('open');
    const merged = await merge();
    expect(merged.statusCode, merged.body).toBe(204);
    expect(merges).toBe(1);
    expect(stored(id).pr?.state).toBe('merged');
    expect(
      app.ctx.repos.cardEvents
        .listByCard(id)
        .some((e) => e.type === 'accepted' && e.payload.merged === true),
    ).toBe(true);
  });
  test('no checks blocks both writes by default and only an explicit project exception permits them', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    const url = pr.url.replace('example.org', 'github.com');
    provider.pulls[0]!.url = url;
    app.ctx.repos.cards.update(id, { pr: { ...stored(id).pr!, url } });
    provider.setChecks(pr.head_sha, []);
    let writes = 0;
    Object.assign(provider, {
      pullFiles: async () => [],
      mergePullRequest: async () => {
        writes++;
        provider.merge(pr.number);
      },
    });
    const write = (op: 'merge' | 'accept') =>
      app.inject({
        method: 'POST',
        url: `/api/cards/${id}/pull-request/${op}`,
        cookies,
        payload: {
          url,
          sha: pr.head_sha,
          base: 'main',
          checks: 'none',
          ...(op === 'merge' ? { method: 'merge' } : {}),
        },
      });
    for (const op of ['accept', 'merge'] as const) {
      const blocked = await write(op);
      expect(blocked.statusCode, blocked.body).toBe(409);
      expect(blocked.json().error.code).toBe('git.checks_required');
    }
    expect(writes).toBe(0);
    expect(role(id)).toBe('review');
    const changed = await app.inject({
      method: 'PATCH',
      url: '/api/projects/demo',
      cookies,
      payload: { defaults: { require_pr_checks: false } },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await write('accept')).statusCode).toBe(204);
    expect(writes).toBe(0);
    expect((await write('merge')).statusCode).toBe(204);
    expect(writes).toBe(1);
  });
  test('owner confirms a GitHub merge for the exact reviewed commit and target', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    const url = `/api/cards/${id}/pull-request/merge`;
    const github = pr.url.replace('example.org', 'github.com');
    provider.pulls[0]!.url = github;
    app.ctx.repos.cards.update(id, { pr: { ...stored(id).pr!, url: github } });
    let merges = 0;
    provider.mergePullRequest = async (_repo, number, sha, method) => {
      expect([number, sha, method]).toEqual([pr.number, pr.head_sha, 'squash']);
      merges++;
      provider.merge(number);
    };
    const checks = (state: 'success' | 'pending' | 'failure') =>
      provider.setChecks(pr.head_sha, [{ name: 'CI', state, url: null }]);
    checks('success');
    const review = url.replace('/merge', '/review');
    const files = [{ filename: 'app.ts', additions: 1, deletions: 0, patch: '+test' }];
    Object.assign(provider, { pullFiles: async () => files });
    expect((await app.inject({ method: 'GET', url: review, cookies })).json()).toMatchObject({
      files,
      sha: pr.head_sha,
    });
    const comment = { url: github, sha: pr.head_sha, body: 'Änderung geprüft' };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: review,
          cookies,
          payload: { ...comment, sha: 'old' },
        })
      ).statusCode,
    ).toBe(409);
    let posted = '';
    Object.assign(provider, {
      commentIssue: async (_repo: unknown, _number: number, body: string) => {
        posted = body;
      },
    });
    expect(
      (await app.inject({ method: 'POST', url: review, cookies, payload: comment })).statusCode,
    ).toBe(204);
    expect(posted).toBe(comment.body);
    const preview = await app.inject({ method: 'GET', url, cookies });
    expect(preview.json()).toMatchObject({
      url: github,
      sha: pr.head_sha,
      base: 'main',
      checks: 'success',
    });
    const payload = {
      url: github,
      sha: pr.head_sha,
      base: 'main',
      checks: 'success',
      method: 'squash',
    };
    expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(401);
    const attempt = (patch: object = {}) =>
      app.inject({ method: 'POST', url, cookies, payload: { ...payload, ...patch } });
    for (const patch of [{ sha: 'changed' }, { base: 'other' }, { url: github + '1' }])
      expect((await attempt(patch)).statusCode).toBe(409);
    for (const state of ['pending', 'failure'] as const) {
      checks(state);
      expect((await attempt()).statusCode).toBe(409);
    }
    expect(merges).toBe(0);
    provider.pulls[0]!.base = 'retargeted';
    checks('success');
    expect((await attempt()).statusCode).toBe(409);
    provider.pulls[0]!.base = 'main';
    provider.setChecks(pr.head_sha, []);
    expect((await attempt()).statusCode).toBe(409);
    checks('success');
    expect((await attempt()).statusCode).toBe(204);
    expect(stored(id).pr?.state).toBe('merged');
    expect(role(id)).toBe('done');
    expect((await attempt()).statusCode).toBe(409);
    expect(merges).toBe(1);
    expect(app.ctx.repos.auditLog.list()).toContainEqual(
      expect.objectContaining({ action: 'git.merged', target: id }),
    );
  });
  test('reopening a reviewed diff after a comment timeout never posts again', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    const url = `/api/cards/${id}/pull-request/review`;
    const github = pr.url.replace('example.org', 'github.com');
    provider.pulls[0]!.url = github;
    app.ctx.repos.cards.update(id, { pr: { ...stored(id).pr!, url: github } });
    Object.assign(provider, { pullFiles: async () => [] });
    const check = () => app.inject({ method: 'GET', url, cookies });
    const preview = (await check()).json();
    let comments = 0;
    provider.commentIssue = async (_repo, number, body) => {
      expect([number, body]).toEqual([pr.number, 'Prüfung abgeschlossen']);
      comments++;
      throw new Error('simulated response timeout after receipt');
    };
    const comment = await app.inject({
      method: 'POST',
      url,
      cookies,
      payload: { sha: preview.sha, url: preview.url, body: 'Prüfung abgeschlossen' },
    });
    expect(comment.statusCode).toBe(502);
    expect(comments).toBe(1);
    expect((await check()).json()).toEqual(preview);
    expect(comments).toBe(1);
  });

  test('a concurrent merge is refused and an ambiguous result reconciles without a second write', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    const url = `/api/cards/${id}/pull-request/merge`;
    const github = pr.url.replace('example.org', 'github.com');
    provider.pulls[0]!.url = github;
    app.ctx.repos.cards.update(id, { pr: { ...stored(id).pr!, url: github } });
    const check = () => app.inject({ method: 'GET', url, cookies });
    const preview = (await check()).json();
    expect(preview.checks).toBe('none');
    const { sha, base, checks } = preview;
    const merge = () =>
      app.inject({
        method: 'POST',
        url,
        cookies,
        payload: { url: github, sha, base, checks, method: 'squash' },
      });
    let calls = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.mergePullRequest = async (_repo, number) => {
      calls++;
      await held;
      provider.merge(number);
      throw new Error('simulated response timeout after receipt');
    };
    // The test project explicitly permits the no-checks path for this race.
    const project = app.ctx.repos.projects.get(stored(id).project_id)!;
    app.ctx.repos.projects.update(project.id, { defaults: { require_pr_checks: false } });
    const first = merge();
    try {
      await expect.poll(() => calls).toBe(1);
      const competing = await merge();
      expect(competing.statusCode).toBe(409);
      expect(competing.json().error.code).toBe('git.merge_busy');
    } finally {
      release();
    }
    const ambiguous = await first;
    expect(ambiguous.statusCode).toBe(502);
    expect(ambiguous.json().error.code).toBe('git.merge_unknown');
    expect((await check()).statusCode).toBe(409);
    expect(calls).toBe(1);
    await service.sync();
    expect(stored(id).pr?.state).toBe('merged');
    expect(role(id)).toBe('done');
    expect((await merge()).statusCode).toBe(409);
    expect(calls).toBe(1);
  });

  test('gives the run its token and audits it', async () => {
    const { connection } = await setup();
    const projectRepo = app.ctx.repos.projectRepos.list()[0]!;
    expect(service.runSecrets(projectRepo, 'run1')).toEqual({
      RUNLANE_GIT_TOKEN: 'github_pat_test_value',
      WERKBANK_GIT_TOKEN: 'github_pat_test_value',
    });
    expect(service.runSecrets({ ...projectRepo, provider: 'local' }, 'run1')).toEqual({});
    expect(app.ctx.repos.auditLog.list()).toContainEqual(
      expect.objectContaining({ action: 'secret.used', target: connection.id }),
    );
  });

  test('an opened pull request moves the card to review', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    expect(role(id)).toBe('review');
    expect(stored(id)).toMatchObject({
      pr: { number: pr.number, state: 'open', checks: 'none' },
    });
    // The board needs the address and the state for its merge button.
    const { project_id } = stored(id);
    const { slug } = app.ctx.repos.projects.get(project_id)!;
    const board = await app.inject({ url: `/api/projects/${slug}/board`, cookies });
    expect(board.json().cards.find((c: { id: string }) => c.id === id).pr).toEqual(stored(id).pr);
    // A pull request of another repository is not taken over.
    service.recordRunResult(id, 'r', { summary: 's', pr_url: 'https://x.test/a/b/pull/9' });
    expect(stored(id).pr?.number).toBe(pr.number);
  });

  test('a repeated result from an earlier run cannot replace the current pull request', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    const first = app.ctx.repos.runs.create({
      card_id: id,
      attempt: 1,
      prompt: 'fixture',
      executor: 'fake',
      status: 'succeeded',
    });
    const latest = app.ctx.repos.runs.create({
      card_id: id,
      attempt: 2,
      prompt: 'fixture',
      executor: 'fake',
      status: 'succeeded',
    });
    const newerPr = await provider.openPullRequest(repo, {
      head: 'runlane/newer',
      base: 'main',
      title: 'X',
      body: '',
    });
    service.recordRunResult(id, latest.id, { summary: 'fixture', pr_url: newerPr.url });
    expect(stored(id).pr?.url).toBe(newerPr.url);
    const comments = app.ctx.repos.cardComments.listByCard(id).length;
    service.recordRunResult(id, first.id, { summary: 'fixture', pr_url: pr.url });
    expect(stored(id).pr?.url).toBe(newerPr.url);
    expect(app.ctx.repos.cardComments.listByCard(id)).toHaveLength(comments);
  });

  test('a rework that follows at once keeps the pull request of the run before it', async () => {
    const { newCard } = await setup();
    const { id, pr } = await newCard();
    const result = { summary: 'fixture', completed: false, pr_url: pr.url };
    const base = { card_id: id, prompt: 'fixture', executor: 'fake' } as const;
    const first = app.ctx.repos.runs.create({ ...base, attempt: 1, status: 'succeeded', result });
    app.ctx.repos.runs.create({ ...base, attempt: 2, status: 'queued' });
    const inbox = app.ctx.repos.columns
      .listByProject(stored(id).project_id)
      .find((c) => c.role === 'waiting')!;
    app.ctx.repos.cards.update(id, { pr: null, column_id: inbox.id });
    service.recordRunResult(id, first.id, result);
    expect(stored(id).pr?.url).toBe(pr.url);
    expect(role(id)).toBe('waiting');
    // Missed once: taken over at the next start.
    app.ctx.repos.cards.update(id, { pr: null });
    service.adoptMissed();
    expect(stored(id).pr?.url).toBe(pr.url);
  });

  test('polling tracks checks, merge and close', async () => {
    const { newCard } = await setup();
    const first = await newCard();
    const second = await newCard();
    provider.setChecks(first.pr.head_sha, [{ name: 'CI', state: 'success', url: null }]);
    await post('/api/pull-requests/sync');
    expect(stored(first.id).pr?.checks).toBe('success');
    // One token read for the whole pass.
    expect(tokens).toHaveLength(1);

    provider.merge(first.pr.number);
    provider.close(second.pr.number);
    await service.sync();
    await service.sync();
    expect([role(first.id), role(second.id)]).toEqual(['done', 'todo']);
    expect(stored(first.id).pr?.state).toBe('merged');
    expect(stored(second.id).pr?.state).toBe('closed');
    const comments = app.ctx.repos.cardComments.list().map((c) => c.body);
    expect(comments.filter((c) => c.includes('gemergt'))).toHaveLength(1);
    expect(comments.filter((c) => c.includes('ohne Merge'))).toHaveLength(1);
  });

  test.each(['webhook first', 'poll first'])(
    '%s reconciles provider state only once',
    async (order) => {
      const { connection, newCard } = await setup();
      const { id, pr } = await newCard();
      const hook = await post(`/api/connections/${connection.id}/webhook`);
      const path = new URL(hook.url).pathname;
      const { signWebhook } = await import('@runlane/providers');
      const body = JSON.stringify({
        action: 'closed',
        repository: { name: 'demo', owner: { login: 'Octo' } },
        pull_request: { number: pr.number, merged: true },
      });
      const deliver = (signature: string, url = path) =>
        app.inject({
          method: 'POST',
          url,
          headers: {
            'content-type': 'application/json',
            'x-github-event': 'pull_request',
            'x-hub-signature-256': signature,
          },
          payload: body,
        });

      expect((await deliver(signWebhook('wrong', body))).statusCode).toBe(401);
      expect((await deliver('', '/api/webhooks/github/nope')).statusCode).toBe(404);

      // The payload claims "merged", but only the provider counts.
      expect((await deliver(signWebhook(hook.secret, body))).statusCode).toBe(202);
      await service.sync();
      expect(role(id)).toBe('review');

      provider.merge(pr.number);
      if (order === 'poll first') await service.sync();
      expect((await deliver(signWebhook(hook.secret, body))).statusCode).toBe(202);
      if (order === 'webhook first') await expect.poll(() => role(id)).toBe('done');
      await service.sync();
      expect(role(id)).toBe('done');
      expect(
        app.ctx.repos.cardComments.list().filter((comment) => comment.body.includes('gemergt')),
      ).toHaveLength(1);
    },
  );
});

describe('github webhook delivery', () => {
  afterEach(() => vi.useRealTimers());

  async function hook() {
    const { connection, newCard } = await setup();
    const { pr } = await newCard();
    const made = await post(`/api/connections/${connection.id}/webhook`);
    const { signWebhook } = await import('@runlane/providers');
    const body = JSON.stringify({
      repository: { name: 'demo', owner: { login: 'octo' } },
      pull_request: { number: pr.number },
    });
    const deliver = (delivery: string | null, secret = made.secret) =>
      app.inject({
        method: 'POST',
        url: new URL(made.url).pathname,
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'pull_request',
          'x-hub-signature-256': signWebhook(secret, body),
          ...(delivery ? { 'x-github-delivery': delivery } : {}),
        },
        payload: body,
      });
    return { deliver };
  }

  test('a repeated delivery id is acknowledged but triggers nothing', async () => {
    const { deliver } = await hook();
    let triggered = 0;
    service.onWebhook(() => triggered++);
    const first = await deliver('d-1');
    expect(first.statusCode).toBe(202);
    expect(first.json()).toEqual({ accepted: true });
    const again = await deliver('d-1');
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ accepted: false });
    expect(triggered).toBe(1);
    await deliver('d-2');
    expect(triggered).toBe(2);
  });

  test('a wrong signature is refused and does not use up the delivery id', async () => {
    const { deliver } = await hook();
    let triggered = 0;
    service.onWebhook(() => triggered++);
    expect((await deliver('d-9', 'wrong')).statusCode).toBe(401);
    expect((await deliver('d-9')).statusCode).toBe(202);
    expect(triggered).toBe(1);
  });

  test('the delivery cache forgets old ids', async () => {
    const { deliver } = await hook();
    let now = 1_000;
    service.now = () => now;
    let triggered = 0;
    service.onWebhook(() => triggered++);
    await deliver('d-1');
    now += 25 * 60 * 60_000;
    await deliver('d-1');
    expect(triggered).toBe(2);
  });

  test('at most one pass per window per connection, the rest is merged', async () => {
    const { deliver } = await hook();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    service.webhookThrottleMs = 10_000;
    let now = 1_000_000;
    service.now = () => now;
    const batches: number[] = [];
    service.onWebhook((filters) => batches.push(filters.length));
    const held: number[] = [];
    service.onWebhookSync = (filters) => held.push(filters.length);

    expect((await deliver('t-1')).json()).toEqual({ accepted: true });
    expect(batches).toEqual([1]);
    now += 2_000;
    expect((await deliver('t-2')).json()).toEqual({ accepted: true });
    now += 2_000;
    await deliver('t-3');
    expect(batches).toEqual([1]);
    expect(held).toEqual([]);
    // The window ends: one merged pass for both held deliveries.
    now += 10_000;
    vi.advanceTimersByTime(10_000);
    expect(held).toEqual([1]);
    expect(batches).toEqual([1, 1]);
    vi.useRealTimers();
  });
});
