import { afterEach, beforeEach, expect, test } from 'vitest';
import { createFakeProvider, ProviderError } from '@runlane/providers';
import { defaultAutomationPolicy, type AutomationPolicy } from '@runlane/shared/automation';
import type { RunResult } from '@runlane/shared';
import { gitService } from '../git/service.ts';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import { tick } from './service.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
}, 30_000);
afterEach(async () => {
  await h.close();
});
const sha = 'a'.repeat(40);
const tests = { command: 'test', passed: true };
const free = { mode: 'auto', goal: 'merge', trust_tests: true, executor: 'fake' } as const;

async function project(patch: Partial<AutomationPolicy> = free) {
  const { ctx } = h.app;
  const { repos } = ctx;
  const { connection } = await h.api('POST', '/api/connections', {
    type: 'github',
    name: 'Demo',
    secret: 'github_pat_for_local_test_only',
  });
  const id = repos.projects.findBySlug('demo')!.id;
  repos.projectRepos.update(repos.projectRepos.listByProject(id)[0]!.id, {
    owner: 'test',
    name: 'demo',
    provider: 'github',
    default_branch: 'main',
    connection_id: connection.id,
    local_path: null,
  });
  const provider = createFakeProvider();
  const merged: number[] = [];
  provider.mergePullRequest = async (_repo, number) => {
    merged.push(number);
    provider.merge(number);
  };
  gitService(ctx).setProviderFactory(() => provider);
  const open = async (head: string, head_sha = sha) => {
    const pr = await provider.openPullRequest(
      { owner: 'test', name: 'demo' },
      { head, base: 'main', title: head, body: '' },
    );
    const url = 'https://github.com/test/demo/pull/' + pr.number;
    Object.assign(provider.pulls.at(-1)!, { url, head_sha });
    provider.setChecks(head_sha, [{ name: 'ci', url: null, state: 'not_run' }]);
    return url;
  };
  const save = async (next: Partial<AutomationPolicy>) => {
    const { version } = (await h.api('GET', '/api/projects/demo/automation')).policy;
    const payload = { ...defaultAutomationPolicy, ...next, version };
    const url = '/api/projects/demo/automation';
    const reply = await h.app.inject({ method: 'PUT', url, payload, cookies: h.cookies });
    expect(reply.statusCode, reply.body).toBe(200);
  };
  await save(patch);
  const host = h.host();
  const sweep = async () => {
    for (let i = 0; i < 4; i++) {
      for (const m of repos.automation.inProject(id))
        if (m.due) repos.automation.update(m.id, { due: '2000' });
      tick(ctx);
      await new Promise((done) => setTimeout(done, 15));
    }
  };
  const work = async (result: Partial<RunResult>, late = true) => {
    await sweep();
    const run = (await h.service.claim(host))!.run;
    await h.running(host, run);
    await h.finish(host, run, { result: { summary: 'Fertig', completed: true, ...result } });
    // The checks of the host had their time to appear.
    if (late) repos.runs.update(run.id, { finished_at: '2026-01-01T00:00:00.000Z' });
    return run;
  };
  const intent = (card: string) => repos.automation.byCard(card)!.intent;
  return { ctx, repos, provider, merged, open, save, sweep, work, intent };
}

test('green tests of the agent bring the card to the target branch and to "Done"', async () => {
  const p = await project();
  const card = await h.card();
  const url = await p.open('runlane/x');
  await p.work({ pr_url: url, revision: sha, tests, open_points: ['Doku ergänzen'] });
  // The review comes first.
  expect(p.merged).toEqual([]);
  const review = await p.work({ findings: [] });
  expect(review.card_id).not.toBe(card.id);
  await p.sweep();
  expect(p.merged).toEqual([1]);
  expect(p.intent(card.id)).toMatchObject({ state: 'done', reason: 'merged' });
  expect(h.columnOf(card.id)).toBe('Erledigt');
});

test('findings and a conflict go back to the agent, then the merge is tried again', async () => {
  const p = await project();
  const card = await h.card();
  const url = await p.open('runlane/x');
  await p.work({ pr_url: url, revision: sha, tests });
  const finding = { severity: 'major', file: 'a.ts', title: 'Fehler', detail: 'x' } as const;
  await p.work({ findings: [finding] });
  expect(h.runsOf(card.id)).toHaveLength(2);
  const merge = p.provider.mergePullRequest!;
  p.provider.mergePullRequest = async () => {
    throw new ProviderError('rejected', 'conflict', 405);
  };
  await p.work({ pr_url: url, revision: sha, tests });
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([]);
  expect(h.runsOf(card.id)).toHaveLength(3);
  p.provider.mergePullRequest = merge;
  await p.work({ pr_url: url, revision: sha, tests });
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([1]);
  expect(h.columnOf(card.id)).toBe('Erledigt');
});

test('red tests, red checks and a changed pull request are never merged', async () => {
  const p = await project();
  const card = await h.card();
  const url = await p.open('runlane/x');
  await p.work({ pr_url: url, revision: sha, tests });
  p.provider.setChecks(sha, [{ name: 'ci', url: null, state: 'failure' }]);
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([]);
  // The red check went back to the agent.
  expect(h.runsOf(card.id)).toHaveLength(2);
  await p.work({ pr_url: url, revision: 'b'.repeat(40), tests });
  await p.work({ findings: [] });
  p.provider.setChecks(sha, []);
  await p.sweep();
  expect(p.merged).toEqual([]);
});

test('without the rule a green result stays a pull request', async () => {
  const p = await project({ ...free, trust_tests: false });
  const card = await h.card();
  const url = await p.open('runlane/x');
  await p.work({ pr_url: url, revision: sha, tests });
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([]);
  expect(p.intent(card.id).state).not.toBe('done');
});

test('pull requests named in a card are merged and closed, others are not touched', async () => {
  // Before the rule the agent gives up; the new rule gives the card another try.
  const p = await project({ mode: 'pr', executor: 'fake' });
  const body = 'Mergen: #1 (PR). Schließen: #2.';
  const card = await h.card({ kind: 'action', body });
  await p.open('one', '1'.repeat(40));
  await p.open('two', '2'.repeat(40));
  await p.open('three', '3'.repeat(40));
  await p.work({ completed: false, missing: 'Werkzeug fehlt' });
  await p.sweep();
  expect(p.intent(card.id)).toMatchObject({ state: 'decision', reason: 'open_points' });
  await p.save(free);
  const run = await p.work({
    pull_requests: [
      { number: 1, action: 'merge' },
      { number: 2, action: 'close' },
      { number: 3, action: 'merge' },
    ],
  });
  expect(run.card_id).toBe(card.id);
  expect(run.prompt).toContain('pull_requests');
  await p.sweep();
  expect(p.provider.pulls.map((x) => x.state)).toEqual(['merged', 'closed', 'open']);
  expect(p.intent(card.id)).toMatchObject({ state: 'done', reason: 'result_confirmed' });
  expect(h.columnOf(card.id)).toBe('Erledigt');
});

test('new project settings do not stop the cards, and as many run at once as allowed', async () => {
  const p = await project({ mode: 'pr', executor: 'fake' });
  const [a, b, c] = [await h.card({ kind: 'research' }), await h.card(), await h.card()];
  await p.sweep();
  expect(h.runsOf(a.id)).toHaveLength(1);
  expect(h.runsOf(b.id)).toHaveLength(0);
  h.defaults({ max_parallel_runs: 2 });
  await p.sweep();
  expect(h.runsOf(b.id)).toHaveLength(1);
  expect(h.runsOf(c.id)).toHaveLength(0);
  const run = (await h.service.claim(h.host()))!.run;
  expect(run.card_id).toBe(a.id);
});

test('a code card gets the repository its labels name', async () => {
  const p = await project({ mode: 'pr', executor: 'fake' });
  const id = p.repos.projects.findBySlug('demo')!.id;
  const [main] = p.repos.projectRepos.listByProject(id);
  const { id: _id, created_at: _c, updated_at: _u, ...rest } = main!;
  const app = p.repos.projectRepos.create({ ...rest, name: 'demo-app', primary: false });
  const named = await h.card({ labels: ['ci', 'demo-app'] });
  await p.sweep();
  expect(p.repos.cards.get(named.id)!.agent_config.repo_id).toBe(app.id);
  expect(h.runsOf(named.id)).toHaveLength(1);
});

test('a card that names several repositories starts in the main one', async () => {
  const p = await project({ mode: 'pr', executor: 'fake' });
  const id = p.repos.projects.findBySlug('demo')!.id;
  const [main] = p.repos.projectRepos.listByProject(id);
  const { id: _id, created_at: _c, updated_at: _u, ...rest } = main!;
  p.repos.projectRepos.create({ ...rest, name: 'demo-app', primary: false });
  const card = await h.card({ body: `Betrifft ${main!.name} und demo-app.` });
  await p.sweep();
  expect(p.repos.cards.get(card.id)!.agent_config.repo_id).toBe(main!.id);
  expect(h.runsOf(card.id)).toHaveLength(1);
});

test('the agent gets its first question back to decide, a second one is for the owner', async () => {
  const p = await project({ mode: 'pr', executor: 'fake' });
  const card = await h.card();
  const host = h.host();
  const ask = async (question: string) => {
    const run = (await h.service.claim(host))!.run;
    expect(run.prompt).toContain('Entscheide selbst');
    await h.running(host, run);
    h.service.askUser(run.id, question);
    await h.finish(host, run, { result: { summary: 'Frage gestellt' } });
    await p.sweep();
  };
  await p.sweep();
  await ask('Welcher Schweregrad?');
  expect(h.runsOf(card.id)).toHaveLength(2);
  await ask('Darf ich dafür 50 Euro ausgeben?');
  expect(h.runsOf(card.id)).toHaveLength(2);
  expect(p.intent(card.id)).toMatchObject({ state: 'decision', reason: 'question' });
});

test('after a usage limit the card waits for the reset and goes on by itself', async () => {
  const p = await project({ mode: 'pr', executor: 'fake' });
  const card = await h.card();
  await p.sweep();
  const host = h.host();
  const run = (await h.service.claim(host))!.run;
  await h.running(host, run);
  // A real agent with a shell may have published something before.
  p.repos.runs.update(run.id, { executor: 'claude-code' });
  const retry_at = new Date(Date.now() + 3_600_000).toISOString();
  await h.finish(host, run, { status: 'failed', exit_reason: 'usage_limit', retry_at });
  expect(p.repos.cardEvents.listByCard(card.id).map((e) => e.type)).toContain('external_started');
  p.repos.runs.update(run.id, { executor: 'fake' });
  await p.sweep();
  const next = h.runsOf(card.id).at(-1)!;
  expect(h.runsOf(card.id)).toHaveLength(2);
  expect(next).toMatchObject({ status: 'queued', not_before: retry_at, parent_run_id: run.id });
  expect(p.intent(card.id)).toMatchObject({ state: 'queued', reason: 'usage_limit' });
});

test('a failed upload goes back to the agent twice, then it is for the owner', async () => {
  const p = await project({ mode: 'pr', executor: 'fake' });
  const card = await h.card();
  const host = h.host();
  await p.sweep();
  for (let i = 1; i <= 3; i++) {
    const run = (await h.service.claim(host))!.run;
    if (i > 1) expect(run.prompt).toContain('nicht hochladen');
    await h.running(host, run);
    await h.finish(host, run, { status: 'failed', exit_reason: 'publish_failed' });
    await p.sweep();
    expect(h.runsOf(card.id)).toHaveLength(Math.min(i + 1, 3));
  }
  expect(p.intent(card.id)).toMatchObject({ state: 'decision', reason: 'failed' });
});

test('up to the pull request: findings go back to the agent, then only the merge is left', async () => {
  const p = await project({ mode: 'pr', review: true, executor: 'fake' });
  const card = await h.card();
  const url = await p.open('runlane/x');
  const result = { pr_url: url, revision: sha, tests, open_points: ['Notiz'] };
  await p.work(result);
  const finding = { severity: 'major', file: 'a.ts', title: 'Fehler', detail: 'x' } as const;
  await p.work({ findings: [finding] });
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(2);
  expect(h.runsOf(card.id)[1]!.prompt).toContain('Eine Prüfung hat Befunde ergeben');
  await p.work(result);
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([]);
  expect(p.intent(card.id)).toMatchObject({ state: 'decision', reason: 'merge_yours' });
});

test('new rules apply to a finished pull request without another run', async () => {
  const p = await project({ mode: 'pr', executor: 'fake' });
  const card = await h.card();
  const url = await p.open('runlane/x');
  await p.work({ pr_url: url, revision: sha, tests });
  await p.sweep();
  expect(p.merged).toEqual([]);
  await p.save(free);
  await p.sweep();
  expect(p.merged).toEqual([1]);
  expect(h.runsOf(card.id)).toHaveLength(1);
});
