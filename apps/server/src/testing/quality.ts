import { expect } from 'vitest';
import { createFakeProvider } from '@runlane/providers';
import { defaultAutomationPolicy } from '@runlane/shared/automation';
import type { RunHarness } from './runs.ts';
import { gitService } from '../git/service.ts';
import { tick } from '../automation/service.ts';
import { evaluateQuality } from '../automation/quality.ts';
import { getPolicy } from '../automation/store.ts';

export const revision = 'a'.repeat(40),
  previous = 'b'.repeat(40),
  merged = 'c'.repeat(40);

export async function commission(h: RunHarness, goal: 'merge' | 'release' = 'release') {
  const ctx = h.app.ctx;
  const { repos } = ctx;
  const project = repos.projects.findBySlug('demo')!;
  const { connection } = await h.api('POST', '/api/connections', {
    type: 'github',
    name: 'Demo',
    secret: 'github_pat_for_local_test_only',
  });
  const repo = repos.projectRepos.update(repos.projectRepos.listByProject(project.id)[0]!.id, {
    owner: 'test',
    name: 'demo',
    provider: 'github',
    default_branch: 'main',
    connection_id: connection.id,
    local_path: null,
  })!;
  const card = await h.card({ acceptance: '- [ ] [ci:build]' });
  const response = await h.app.inject({
    method: 'PUT',
    url: '/api/projects/demo/automation',
    cookies: h.cookies,
    payload: {
      ...defaultAutomationPolicy,
      mode: 'auto',
      goal,
      budget_usd: 100,
      repo_id: repo.id,
      paths: ['docs/'],
    },
  });
  expect(response.statusCode, response.body).toBe(200);
  const policy = getPolicy(ctx, project.id);
  const host = h.host();
  await h.api('POST', '/api/cards/' + card.id + '/automation', {
    action: 'start',
    policy_version: policy.version,
    operation_id: 'pilot',
    version: 0,
    updated_at: card.updated_at,
  });
  const first = (await h.service.claim(host))!.run;
  const git = gitService(ctx);
  const provider = createFakeProvider();
  git.setProviderFactory(() => provider);
  const url = 'https://github.com/test/demo/pull/1';
  await provider.openPullRequest(repo, {
    head: first.branch ?? 'runlane/demo',
    base: 'main',
    title: 'Pilot',
    body: '',
  });
  Object.assign(provider.pulls[0]!, { url, head_sha: revision });
  provider.setChecks(revision, [{ name: 'build', url: null, state: 'success' }]);
  provider.pullProof = async (ref, n) => ({
    pull: await provider.getPullRequest(ref, n),
    baseSha: previous,
    paths: ['docs/pilot.md'],
    checks: ['build'],
    protectedMerge: false,
    mergedSha: provider.pulls[0]!.state === 'merged' ? merged : null,
  });
  await h.running(host, first);
  await h.finish(host, first, {
    result: {
      completed: true,
      summary: 'Updated pilot',
      revision,
      pr_url: url,
      tests: { passed: true, command: 'test' },
      criteria: [{ index: 1, status: 'met' }],
    },
  });
  const review = (await h.service.claim(host))!.run;
  h.service.report(review.id, { summary: 'Checked', findings: [] });
  await h.finish(host, review, { result: { summary: 'Checked' } });
  const run = repos.runs.get(first.id)!;
  const current = () => repos.cards.get(card.id)!;
  const verdict = () => evaluateQuality(ctx, current(), run, policy);
  await git.sync();
  expect(verdict().reason).toBe('merge_forbidden');
  const check = () => {
    const order = repos.automation.byCard(card.id)!;
    repos.automation.update(order.id, { due: '2000' });
    tick(ctx);
  };
  return { ctx, repo, project, card, run, policy, provider, git, current, check, verdict };
}
