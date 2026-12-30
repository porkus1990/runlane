/** A project whose standing order runs on the fake executor and a fake host of pull requests. */
import { createFakeProvider } from '@runlane/providers';
import type { RunResult, Runner } from '@runlane/shared';
import { defaultAutomationPolicy, type AutomationPolicy } from '@runlane/shared/automation';
import { expect } from 'vitest';
import { tick } from '../automation/service.ts';
import { gitService } from '../git/service.ts';
import type { RunHarness } from './runs.ts';

export const sha = 'a'.repeat(40);
export const tests = { command: 'test', passed: true };
export const upToPr = { mode: 'auto', goal: 'pr', executor: 'fake' } as const;
export const toMerge = { ...upToPr, goal: 'merge', trust_tests: true } as const;

export async function automationProject(h: RunHarness, patch: Partial<AutomationPolicy> = upToPr) {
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

  const open = async (head: string, head_sha = sha, base = 'main') => {
    const pr = await provider.openPullRequest(
      { owner: 'test', name: 'demo' },
      { head, base, title: head, body: '' },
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

  let host: Runner | undefined;
  const runner = () => (host ??= h.host());
  const sweep = async () => {
    for (let i = 0; i < 4; i++) {
      for (const m of repos.automation.inProject(id))
        if (m.due) repos.automation.update(m.id, { due: '2000' });
      tick(ctx);
      await new Promise((done) => setTimeout(done, 15));
    }
  };
  /** The next queued run, taken and reported as working. */
  const start = async () => {
    await sweep();
    const claimed = await h.service.claim(runner());
    if (!claimed) {
      const orders = repos.automation.inProject(id).map((m) => {
        const runs = h.runsOf(m.card_id).map((r) => `${r.status}/${r.exit_reason}/${r.not_before}`);
        return `${m.intent.state}/${m.intent.reason} [${runs.join(' ')}]`;
      });
      const count = repos.automation.inProject(id).map((m) => h.runsOf(m.card_id).length);
      throw new Error(`No run to take (${count.join(',')}): ${orders.join('; ').slice(0, 300)}`);
    }
    const run = claimed.run;
    await h.running(runner(), run);
    return run;
  };
  const end = async (
    run: Awaited<ReturnType<typeof start>>,
    patch: Parameters<RunHarness['finish']>[2] = {},
    late = true,
  ) => {
    await h.finish(runner(), run, patch);
    // The checks of the host had their time to appear.
    if (late)
      repos.runs.update(run.id, { finished_at: new Date(Date.now() - 3_600_000).toISOString() });
  };
  const work = async (result: Partial<RunResult> = {}) => {
    const run = await start();
    await end(run, { result: { summary: 'Fertig', completed: true, ...result } });
    return run;
  };
  const fail = async (exit_reason: string, status: 'failed' | 'timed_out' = 'failed') => {
    const run = await start();
    await end(run, { status, exit_reason, result: null }, false);
    await sweep();
    // The pause before an automatic retry passes.
    for (const queued of repos.runs.listByStatus(['queued']))
      repos.runs.update(queued.id, { not_before: null });
    return run;
  };
  /** A code card whose work is finished and waits as an open pull request. */
  const finished = async (result: Partial<RunResult> = {}) => {
    const card = await h.card();
    const url = await open('runlane/' + card.number);
    await work({ pr_url: url, revision: sha, tests, ...result });
    await sweep();
    return { card, url };
  };
  const intent = (card: string) => repos.automation.byCard(card)!.intent;
  const command = async (card: string, action: string, extra: object = {}, status = 200) => {
    const detail = await h.api('GET', `/api/cards/${card}/automation`);
    const reply = await h.app.inject({
      method: 'POST',
      url: `/api/cards/${card}/automation`,
      cookies: h.cookies,
      payload: {
        action,
        version: detail.intent?.version ?? 0,
        policy_version: detail.policy.version,
        operation_id: `${action}-${Math.random()}`,
        ...extra,
      },
    });
    expect(reply.statusCode, reply.body).toBe(status);
    await sweep();
    return reply.json();
  };
  const move = async (card: string, column: string, extra: object = {}, status = 200) => {
    const reply = await h.app.inject({
      method: 'POST',
      url: `/api/cards/${card}/move`,
      cookies: h.cookies,
      payload: { column_id: h.column(column), ...extra },
    });
    expect(reply.statusCode, reply.body).toBe(status);
    await sweep();
    return reply.json();
  };
  const state = async (card: string) => (await h.api('GET', `/api/cards/${card}/automation`)).state;
  return {
    ctx,
    repos,
    id,
    provider,
    merged,
    open,
    save,
    runner,
    sweep,
    start,
    end,
    work,
    fail,
    finished,
    intent,
    command,
    move,
    state,
  };
}
export type AutomationProject = Awaited<ReturnType<typeof automationProject>>;
