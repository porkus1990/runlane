import { objectiveHandoff } from './plan-evidence.ts';
import type { PlanStep } from '@runlane/shared';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdir, writeFile, readFile, readdir, chmod, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { processRelease, releaseBlocked } from './release.ts';
import { createFakeProvider, createGithubProvider, type PullProof } from '@runlane/providers';
import { defaultAutomationPolicy, type AutomationPolicy } from '@runlane/shared/automation';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import { gitService } from '../git/service.ts';
import { evaluateQuality, mergeApproved } from './quality.ts';
import { evidenceFor, permittedPaths } from './quality-evidence.ts';
import { authority, scopeHash } from './store.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
}, 30_000);
afterEach(async () => {
  vi.useRealTimers();
  await h?.close();
});

const revision = 'a'.repeat(40);
const merged = 'b'.repeat(40);
const baseSha = 'c'.repeat(40);
const repoRef = { owner: 'test', name: 'demo' };
const url = 'https://github.com/test/demo/pull/1';

async function setup(
  acceptance = '- [ ] [ci:build]',
  withReview = true,
  goal: AutomationPolicy['goal'] = 'merge',
  ci = false,
) {
  const ctx = h.app.ctx;
  const { repos } = ctx;
  if (ci) h.defaults({ ci_repair: true });
  const card = await h.card({
    acceptance,
    agent_config: { executor: 'fake', ...(withReview ? { review_after_success: 'same' } : {}) },
  });
  const project = repos.projects.get(card.project_id)!;
  const host = h.host();
  const first = (await h.claim(host, card.id)).run;
  await h.finish(host, first, {
    result: {
      summary: 'Done',
      revision,
      tests: { passed: true, command: 'test' },
      criteria: [{ index: 1, status: 'met' }],
    },
  });
  if (withReview) {
    const review = (await h.service.claim(host))!;
    h.service.report(review.run.id, { summary: 'Reviewed', findings: [] });
    await h.finish(host, review.run, { result: { summary: 'Reviewed' } });
  }
  const run = repos.runs.get(first.id)!;
  const { connection } = await h.api('POST', '/api/connections', {
    type: 'github',
    name: 'Demo',
    secret: 'github_pat_for_local_test_only',
  });
  const repo = repos.projectRepos.update(repos.projectRepos.listByProject(project.id)[0]!.id, {
    ...repoRef,
    provider: 'github',
    connection_id: connection.id,
    local_path: null,
  })!;
  const provider = createFakeProvider();
  const pr = await provider.openPullRequest(repoRef, {
    head: 'runlane/demo',
    base: 'main',
    title: 'demo',
    body: '',
  });
  Object.assign(provider.pulls[0]!, { url, head_sha: revision });
  provider.setChecks(revision, [{ name: 'build', url: null, state: 'success' }]);
  const proof: Omit<PullProof, 'pull'> = {
    baseSha,
    checks: ['build'],
    paths: ['docs/intro.md'],
    protectedMerge: true,
    mergedSha: null,
  };
  provider.pullProof = async (r, n) => ({ ...proof, pull: await provider.getPullRequest(r, n) });
  const writes: string[] = [];
  provider.mergeProtected = async (_r, n, target) => {
    writes.push(target.sha);
    expect(target).toEqual({ sha: revision, base: 'main', baseSha });
    provider.merge(n);
    proof.mergedSha = merged;
    throw new Error('receipt lost');
  };
  const git = gitService(ctx);
  git.setProviderFactory(() => provider);
  const c = repos.cards.update(card.id, {
    pr: { url, number: pr.number, state: 'open', checks: 'none' },
  })!;
  const owner = 'user:' + repos.users.list()[0]!.id;
  const policy: AutomationPolicy = {
    ...defaultAutomationPolicy,
    version: 1,
    mode: 'auto',
    pickup: false,
    goal,
    repo_id: repo.id,
    paths: ['docs/'],
  };
  repos.automation.policies.create({
    id: project.id,
    project_id: project.id,
    activated_by: owner,
    activated_at: new Date().toISOString(),
    policy,
  });
  repos.automation.create({
    card_id: c.id,
    project_id: project.id,
    root_id: c.id,
    owner,
    origin: 'user',
    scope_hash: scopeHash(ctx, c, project),
    policy_hash: authority(ctx, c.project_id),
    intent: {
      card_id: c.id,
      version: 1,
      state: 'review',
      reason: 'checks_pending',
      goal,
      run_id: run.id,
      parent_id: null,
      next_at: null,
    },
  });
  await git.sync();
  const current = () => repos.cards.get(c.id)!;
  const state = (overrides: Partial<AutomationPolicy> = {}) =>
    evaluateQuality(ctx, current(), run, { ...policy, ...overrides });
  const send = (allowed = () => true) => mergeApproved(ctx, current(), run, policy, allowed);
  return { ctx, current, run, policy, provider, proof, git, state, send, writes };
}

test('T21 unverified prose stays open even with a model verdict and a green PR', async () => {
  const { state } = await setup('The result looks good');
  expect(state()).toEqual({ action: 'decision', reason: 'criteria_open' });
});
test('T23 no review and no path or provider guarantee cannot authorize unattended merge', async () => {
  const { state, git, provider, proof } = await setup(undefined, false);
  expect(state({ goal: 'pr' })).toEqual({ action: 'done', reason: 'pr_ready' });
  expect(state()).toEqual({ action: 'decision', reason: 'review_required' });
  proof.checks = null;
  await git.sync();
  expect(state().reason).toBe('tests_missing');
  provider.pulls[0]!.base = 'changed';
  await git.sync();
  expect(state().reason).toBe('pr_changed');
});
test('T25 revalidates the target, paths, branch protection, revision and permissions', async () => {
  const { provider, proof, send, state, git, writes } = await setup();
  expect(state().action).toBe('merge');
  expect((await send(() => false)).action).toBe('decision');
  proof.paths = ['docs/manual', 'docs/.github/workflows/run.yml'];
  await git.sync();
  expect(state().reason).toBe('merge_forbidden');
  proof.paths = ['docs/manual'];
  proof.protectedMerge = false;
  await git.sync();
  expect(state().reason).toBe('merge_forbidden');
  proof.protectedMerge = true;
  await git.sync();
  provider.pulls[0]!.head_sha = 'f'.repeat(40);
  await send();
  expect(writes).toEqual([]);
  expect(state().reason).toBe('pr_changed');
});
test('a closed PR remains blocked until a fresh targeted read confirms the same reopened change', async () => {
  const { git, current, provider, state } = await setup();
  const pull = provider.pulls[0]!;
  pull.state = 'closed';
  await git.sync();
  expect(state().reason).toBe('pr_changed');
  pull.state = 'open';
  pull.head_sha = '7'.repeat(40);
  await git.sync({ numbers: [1] });
  expect(current().pr?.state).toBe('closed');
  pull.head_sha = revision;
  await git.sync({ numbers: [1] });
  expect(current().pr?.state).toBe('open');
  expect(state().action).toBe('merge');
});
test('T26 two concurrent deliveries and a lost merge acknowledgement produce one confirmed effect', async () => {
  const { send, writes, current, state, ctx, policy, run } = await setup();
  await Promise.all([send(), send()]);
  expect(writes).toEqual([revision]);
  expect(state()).toEqual({ action: 'done', reason: 'merged' });
  expect(evidenceFor(ctx, current(), run, policy)?.mergedSha).toBe(merged);
  expect(h.columnOf(current().id)).not.toBe('Erledigt');
  expect(state({ goal: 'release' }).reason).toBe('release_missing');
  await send();
  expect(writes).toHaveLength(1);
});
test('T22 repeated failing CI and a provider outage cause no duplicate code repairs', async () => {
  const { git, current, run } = await setup(undefined, true, 'merge', true);
  const ci = (name: string) =>
    git.onCiFailure(current().id, revision, [{ name, state: 'failure', url: null }]);
  ci('service unavailable');
  expect(h.runsOf(run.card_id)).toHaveLength(1);
  expect(h.events(run.card_id).find((e) => e.type === 'checks_failed')?.payload.stopped).toBe(
    'refused',
  );
  for (let i = 0; i < 10; i++) ci('build');
  expect(h.runsOf(run.card_id)).toHaveLength(1);
});
test('T22 ten identical CI failures cause exactly one authorized repair for this revision', async () => {
  const { git, current, run } = await setup(undefined, true, 'merge', true);
  for (let i = 0; i < 10; i++)
    git.onCiFailure(current().id, revision, [{ name: 'build', state: 'failure', url: null }]);
  expect(h.runsOf(run.card_id)).toHaveLength(2);
  expect(h.events(run.card_id).filter((e) => e.type === 'ci_repair')).toHaveLength(1);
});
test('T24 a pending external effect blocks a new write even if all checks passed', async () => {
  const { ctx, run, state, send, writes } = await setup();
  ctx.repos.cardEvents.create({
    card_id: run.card_id,
    actor: 'system',
    type: 'external_started',
    payload: { run_id: run.id, tool: 'gmail.send', fingerprint: 'test' },
  });
  expect(state().reason).toBe('external_unknown');
  await send();
  expect(writes).toEqual([]);
});
test('only explicit paths outside protected directories qualify', () => {
  expect(permittedPaths(['docs/a.md'], ['docs'])).toBe(true);
  for (const path of [
    'docs/a/../auth',
    'docs/.env',
    'docs/',
    'docs/secrets/key',
    'docs.bak/a.md',
    'docs/key.pem',
    'docs/migrations/hello',
  ]) {
    expect(permittedPaths([path], ['docs'])).toBe(false);
  }
  expect(permittedPaths(['docs/a.md'], [])).toBe(false);
});
test('GitHub snapshots require complete successful checks and both sides of renames, never claim base CAS', async () => {
  let conclusion = 'success';
  const descriptor = { full_name: 'test/demo' };
  const provider = createGithubProvider({
    token: 'test',
    fetcher: async (source) => {
      const route = new URL(String(source)).pathname;
      if (route.endsWith('/check-runs'))
        return Response.json({
          total_count: 1,
          check_runs: [{ head_sha: revision, status: 'completed', name: 'test', conclusion }],
        });
      if (route.endsWith('/status')) return Response.json({ total_count: 0, statuses: [] });
      if (route.endsWith('/files'))
        return Response.json([
          { filename: 'docs/a.md', previous_filename: 'auth/a.md', status: 'renamed' },
        ]);
      return Response.json({
        number: 1,
        html_url: url,
        title: 'test',
        state: 'open',
        draft: false,
        changed_files: 1,
        head: { ref: 'test', repo: descriptor, sha: revision },
        base: { ref: 'main', repo: descriptor, sha: baseSha },
      });
    },
  });
  const get = () => provider.pullProof!(repoRef, 1);
  expect(await get()).toMatchObject({
    protectedMerge: false,
    checks: ['test'],
    paths: ['docs/a.md', 'auth/a.md'],
  });
  expect(provider.mergeProtected).toBeUndefined();
  conclusion = 'skipped';
  expect((await get()).checks).toBeNull();
});
test('T27/T28 protected local handoff checks both stages, stops on regression and never resends', async () => {
  const { ctx, run, current, policy, send, state } = await setup(undefined, true, 'release');
  expect((await send()).reason).toBe('release_missing');
  const incoming = join(h.box.root, 'receipts');
  const outgoing = join(h.box.root, 'spool');
  await mkdir(incoming, { mode: 0o700 });
  await mkdir(outgoing, { mode: 0o700 });
  ctx.config.releaseEvidenceDir = incoming;
  ctx.config.releaseRequestDir = outgoing;
  const tick = () => processRelease(ctx, current(), run, policy);
  const write = (suffix: string, record: object) =>
    writeFile(join(incoming, run.id + suffix + '.json'), JSON.stringify(record), { mode: 0o600 });
  const out = (suffix: string) => join(outgoing, run.id + '.' + suffix + '.json');
  const files = () => readdir(outgoing);
  const start = Date.now();
  const at = (m: number) => new Date(start + m * 60_000).toISOString();
  const scope = {
    project: current().project_id,
    repository: policy.repo_id,
    card: run.card_id,
    run: run.id,
    branch: 'main',
    policy_version: 1,
    migration: 'none',
  };
  const target = { revision: merged, previous: baseSha, artifact: 'f'.repeat(64) };
  const g = { ...scope, ...target, stage: 'staging', authorized_at: at(0), expires_at: at(90) };
  await tick();
  expect(await files()).toEqual([]);
  await write('.staging', { ...g, project: run.card_id });
  await tick();
  expect(await files()).toEqual([]);
  await write('.staging', { ...g, migration: 'irreversible' });
  await tick();
  expect(await files()).toEqual([]);
  await write('.staging', g);
  await chmod(incoming, 0o755);
  await tick();
  expect(await files()).toEqual([]);
  await chmod(incoming, 0o700);
  await Promise.all([tick(), tick()]);
  expect(await files()).toEqual([run.id + '.staging.json']);
  const staged = JSON.parse(await readFile(out('staging'), 'utf8'));
  expect(staged).toMatchObject({ ...target, operation: 'release:' + run.id + ':staging' });
  await unlink(out('staging'));
  const sample = {
    ...target,
    smoke_passed: true,
    baseline_rate: 0.001,
    requests: 1_000,
    errors: 1,
  };
  const staging = { ...sample, deployed_at: at(1), observed_until: at(21) };
  vi.setSystemTime(new Date(at(25)));
  const production = { ...g, stage: 'production', authorized_at: at(24), staging };
  await write('.production', { ...production, staging: { ...staging, errors: 22 } });
  await tick();
  expect(await files()).toEqual([]);
  await write('.production', { ...production, artifact: 'd'.repeat(64) });
  await tick();
  expect(await files()).toEqual([]);
  await write('.production', production);
  await tick();
  expect(await files()).toEqual([run.id + '.production.json']);
  expect(JSON.parse(await readFile(out('production'), 'utf8'))).toMatchObject({
    ...target,
    operation: 'release:' + run.id + ':production',
  });
  await unlink(out('production'));
  await tick();
  expect(await files()).toEqual([]);
  vi.setSystemTime(new Date(at(65)));
  const receipt = {
    ...scope,
    staging,
    production_authorized_at: at(24),
    production: { ...sample, deployed_at: at(26), observed_until: at(45) },
    rollback_authorized: true,
  };
  await write('', { ...receipt, regression: { revision: merged, observed_at: at(34) } });
  await tick();
  await tick();
  expect(state().reason).toBe('release_unhealthy');
  expect(releaseBlocked(ctx, scope.project)).toBe(true);
  const incidents = ctx.repos.cards
    .listByProject(scope.project)
    .filter((c) => c.external_ref?.type === 'release_incident');
  expect(incidents).toHaveLength(1);
  expect(incidents[0]!.body).toContain('Rückweg prüfen');
  expect(await files()).toEqual([]);
  await write('', { ...receipt, production: { ...receipt.production, observed_until: at(64) } });
  await tick();
  expect(state()).toEqual({ action: 'done', reason: 'released' });
});
test('automatic handoff requires an opted-in, reviewed, merged CI result inside both scopes', async () => {
  const { ctx, current, run, policy, provider, proof, git } = await setup();
  provider.merge(1);
  proof.mergedSha = merged;
  await git.sync();
  const receipt = evidenceFor(ctx, current(), run, policy)!;
  expect(receipt?.paths).toEqual(['docs/intro.md']);
  const config = { ...policy, handoff_ci: true };
  const data: PlanStep = {
    key: 'A',
    executor: 'fake',
    model: 'fixture',
    title: 'Docs',
    description: 'Document a step',
    phase: 'implementation',
    role: 'developer',
    check_command: 'test',
    paths: ['docs/intro.md'],
    criteria: ['[ci:build]'],
    estimate: {
      minutes: 1,
      attempts: 1,
      input_units: { min: 1, max: 2 },
      output_units: { min: 1, max: 2 },
      tool_units: { min: 0, max: 0 },
    },
  };
  const finished = { ...run, result: { ...run.result!, completed: true } };
  expect(objectiveHandoff(data, finished, config, receipt)).toBe(true);
  expect(objectiveHandoff(data, finished, policy, receipt)).toBe(false);
  expect(
    objectiveHandoff({ ...data, criteria: ['Great experience'] }, finished, config, receipt),
  ).toBe(false);
  expect(
    objectiveHandoff({ ...data, required_artifacts: ['report.txt'] }, finished, config, receipt),
  ).toBe(false);
  expect(objectiveHandoff(data, finished, config, { ...receipt, paths: ['docs/other.md'] })).toBe(
    false,
  );
  expect(objectiveHandoff(data, finished, config, { ...receipt, state: 'open' })).toBe(false);
});
