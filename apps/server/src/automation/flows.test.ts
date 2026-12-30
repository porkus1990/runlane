/** One test per flow of the standing order: what happens next, and where the card stands. */
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ProviderError } from '@runlane/providers';
import { createCard } from '../board/cards.ts';
import { repairCi } from '../runs/repair.ts';
import { RUNS_PER_CARD_KEY } from '../runs/settings.ts';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import { automationProject, sha, tests, toMerge, upToPr } from '../testing/automation.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
}, 30_000);
afterEach(async () => {
  await h.close();
});

const finding = (severity: 'blocker' | 'major') =>
  ({ severity, file: 'a.ts', title: 'Fehler', detail: 'x' }) as const;

test('free slot: what goes on comes first, a run is only made once there is room', async () => {
  const p = await automationProject(h);
  const first = await h.card();
  const second = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests: { command: 'test', passed: false } });
  await p.sweep();
  // Red tests: the rework of the first card takes the slot, the second card has no run yet.
  expect(h.runsOf(first.id)).toHaveLength(2);
  expect(h.runsOf(second.id)).toHaveLength(0);
});

test('free slot: the own card does not count as taken', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(1);
});

test('in progress only holds cards an agent works on', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  expect(h.columnOf(card.id)).toBe('Bereit');
  expect((await p.state(card.id)).id).toBe('wait');
  await p.start();
  expect(h.columnOf(card.id)).toBe('Umsetzung');
  expect((await p.state(card.id)).id).toBe('run');
});

test('code finished, pull request is the goal: the card is handed over in review', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  expect(await p.state(card.id)).toMatchObject({ id: 'merge', code: 'merge_yours' });
  expect(h.columnOf(card.id)).toBe('Review');
  expect(p.merged).toEqual([]);
});

test('code finished, merge is the goal: it is merged and done', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([1]);
  expect(h.columnOf(card.id)).toBe('Erledigt');
});

test('code finished without changes: done', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ no_changes: true });
  await p.sweep();
  expect(p.intent(card.id).state).toBe('done');
});

test('review fails or has no result: repeated twice, then "unreviewed" and never merged', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  for (let i = 0; i < 3; i++) await p.work({});
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ id: 'merge', code: 'unreviewed' });
  expect(p.merged).toEqual([]);
});

test('blocker findings: two rounds by the agent, then the owner', async () => {
  const p = await automationProject(h, { ...upToPr, review: true });
  const card = await h.card();
  const url = await p.open('runlane/a');
  for (let round = 0; round < 3; round++) {
    await p.work({ pr_url: url, revision: sha, tests });
    await p.work({ findings: [finding('blocker')] });
    await p.sweep();
  }
  expect(h.runsOf(card.id)).toHaveLength(3);
  expect(await p.state(card.id)).toMatchObject({ id: 'you', code: 'review_findings' });
  expect(h.columnOf(card.id)).toBe('Wartet auf dich');
});

test('major findings: two rounds, then ready to merge with a note', async () => {
  const p = await automationProject(h, { ...toMerge });
  const card = await h.card();
  const url = await p.open('runlane/a');
  for (let round = 0; round < 3; round++) {
    await p.work({ pr_url: url, revision: sha, tests });
    await p.work({ findings: [finding('major')] });
    await p.sweep();
  }
  expect(h.runsOf(card.id)).toHaveLength(3);
  expect(await p.state(card.id)).toMatchObject({ id: 'merge', code: 'findings_open' });
  expect(p.merged).toEqual([]);
});

test('red tests: two rounds by the agent, then the owner', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const url = await p.open('runlane/a');
  const red = { command: 'test', passed: false };
  for (let round = 0; round < 3; round++)
    await p.work({ pr_url: url, revision: sha, tests: { ...red, output: 'Fehler ' + round } });
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(3);
  expect(await p.state(card.id)).toMatchObject({ id: 'you', code: 'tests_failed' });
});

test('missing tests: two rounds, then ready to merge as "untested", never merged', async () => {
  const p = await automationProject(h, toMerge);
  h.defaults({ test_command: 'test' });
  const card = await h.card();
  const url = await p.open('runlane/a');
  for (let round = 0; round < 3; round++) await p.work({ pr_url: url, revision: sha });
  await p.work({ findings: [] });
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(3);
  expect(await p.state(card.id)).toMatchObject({ id: 'merge', code: 'tests_missing' });
  expect(p.merged).toEqual([]);
});

test('red CI: two rounds by the agent, then the owner continues', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const url = await p.open('runlane/a');
  for (let round = 0; round < 3; round++) {
    const head = String(round + 1).repeat(40);
    Object.assign(p.provider.pulls[0]!, { head_sha: head });
    p.provider.setChecks(head, [{ name: 'ci', url: null, state: 'success' }]);
    await p.work({ pr_url: url, revision: head, tests });
    // The host reports a red check for this commit.
    const { repos } = p;
    repos.cards.update(card.id, { pr: { ...repos.cards.get(card.id)!.pr!, checks: 'failure' } });
    repairCi(p.ctx, h.service, card.id, head, [{ name: 'ci', url: null }]);
    await p.sweep();
  }
  expect(h.runsOf(card.id)).toHaveLength(3);
  expect(await p.state(card.id)).toMatchObject({ code: 'checks_failed', primary: 'continue' });
});

test('CI that did not run does not block', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  expect((await p.state(card.id)).code).toBe('merge_yours');
});

test('merge by Runlane fails: tried three times, then the owner', async () => {
  const p = await automationProject(h, toMerge);
  let calls = 0;
  p.provider.mergePullRequest = async () => {
    calls++;
    throw new ProviderError('forbidden', 'no', 403);
  };
  const card = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  await p.work({ findings: [] });
  for (let i = 0; i < 5; i++) {
    await p.sweep();
    // Ten minutes pass.
    p.ctx.db.$client
      .prepare(
        "update card_events set created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-601 seconds') where card_id = ?",
      )
      .run(card.id);
  }
  expect(calls).toBe(3);
  expect((await p.state(card.id)).id).toBe('you');
});

test('merge conflict after the click on merge: the agent takes it over', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  p.provider.mergePullRequest = async () => {
    throw new ProviderError('rejected', 'conflict', 405);
  };
  const reply = await h.app.inject({
    method: 'POST',
    url: `/api/cards/${card.id}/pull-request/merge`,
    cookies: h.cookies,
    payload: {
      url: p.provider.pulls[0]!.url,
      sha,
      base: 'main',
      checks: 'not_run',
      method: 'squash',
      unchecked: true,
    },
  });
  expect(reply.json()).toMatchObject({ error: { code: 'git.merge_rework' } });
  expect(h.runsOf(card.id)).toHaveLength(2);
});

test('a task that is no code is done', async () => {
  const p = await automationProject(h);
  const card = await h.card({ kind: 'research' });
  await p.work({});
  await p.sweep();
  expect(p.intent(card.id).state).toBe('done');
  expect(h.columnOf(card.id)).toBe('Erledigt');
});

test('the agent says something is missing: the owner, with the agent’s words', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ completed: false, missing: 'Zugang fehlt' });
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({
    id: 'you',
    code: 'open_points',
    detail: 'Zugang fehlt',
  });
});

test('the agent names an existing pull request from the card: it is linked', async () => {
  const p = await automationProject(h);
  const url = await p.open('fix');
  const card = await h.card({ body: 'Bring #1 zu Ende.' });
  await p.work({ pull_requests: [{ number: 1, action: 'merge' }], tests });
  await p.sweep();
  expect(p.repos.cards.get(card.id)!.pr).toMatchObject({ number: 1, url });
  expect((await p.state(card.id)).code).toBe('merge_yours');
});

test('a named pull request for another branch is not linked', async () => {
  const p = await automationProject(h);
  await p.open('fix', sha, 'other');
  const card = await h.card({ body: 'Bring #1 zu Ende.' });
  await p.work({ pull_requests: [{ number: 1, action: 'merge' }], tests });
  await p.sweep();
  expect(p.repos.cards.get(card.id)!.pr).toBeNull();
  expect((await p.state(card.id)).id).toBe('you');
});

test('follow-up cards are worked like all others and the main card waits for them', async () => {
  const p = await automationProject(h);
  const card = await h.card({ kind: 'research' });
  const run = await p.start();
  const part = createCard(
    p.ctx,
    p.ctx.repos.projects.get(card.project_id)!,
    { title: 'Teil', body: 'Tu den Teil.', column_id: h.column('Ideen') },
    `agent:${run.id}`,
  );
  p.ctx.repos.cardEvents.create({
    card_id: card.id,
    actor: `agent:${run.id}`,
    type: 'follow_up_created',
    payload: { card_id: part.id, part_of_task: true },
  });
  await p.end(run, { result: { summary: 'Geteilt', completed: true } });
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ id: 'hold', code: 'children' });
  await p.work({ no_changes: true });
  await p.sweep();
  await p.sweep();
  expect(p.intent(card.id).state).toBe('done');
});

test('a question goes back to the agent once per start of the counters', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const ask = async () => {
    const run = await p.start();
    h.service.askUser(run.id, 'Wie?');
    await p.end(run, { result: { summary: 'Frage' } }, false);
    await p.sweep();
  };
  await ask();
  expect(h.runsOf(card.id)).toHaveLength(2);
  await ask();
  expect(h.runsOf(card.id)).toHaveLength(2);
  expect(await p.state(card.id)).toMatchObject({ id: 'ask', code: 'question' });
  expect(h.columnOf(card.id)).toBe('Wartet auf dich');
});

test('usage limit: no new run of this model until the reset, then one card first', async () => {
  const p = await automationProject(h);
  h.defaults({ max_parallel_runs: 3 });
  const cards = [await h.card(), await h.card()];
  const run = await p.start();
  const retry_at = new Date(Date.now() + 3_600_000).toISOString();
  await p.end(run, { status: 'failed', exit_reason: 'usage_limit', retry_at, result: null }, false);
  await p.sweep();
  expect(await h.service.claim(p.runner())).toBeNull();
  const state = await p.state(cards[0]!.id);
  expect(state).toMatchObject({ id: 'limit', until: retry_at });
  // The reset has passed: one card tries, the others follow once it succeeded.
  for (const r of p.repos.runs.listByStatus(['queued']))
    p.repos.runs.update(r.id, { not_before: null });
  p.ctx.db.$client
    .prepare("update card_events set payload = ? where type = 'usage_limit'")
    .run(JSON.stringify({ run_id: run.id, reset_at: '2026-01-01T00:00:00.000Z' }));
  const probe = await h.service.claim(p.runner());
  expect(probe).not.toBeNull();
  expect(await h.service.claim(p.runner())).toBeNull();
  await h.running(p.runner(), probe!.run);
  await p.end(probe!.run, { result: { summary: 'Fertig', completed: true, no_changes: true } });
  expect(await h.service.claim(p.runner())).not.toBeNull();
});

for (const reason of [
  'publish_failed',
  'runner_lost',
  'runner_stopped',
  'runner_restarted',
  'self_fenced',
  'network_error',
])
  test(`${reason}: continued twice, then the owner`, async () => {
    const p = await automationProject(h);
    const card = await h.card();
    for (let i = 0; i < 3; i++) await p.fail(reason);
    expect(h.runsOf(card.id)).toHaveLength(3);
    expect((await p.state(card.id)).id).toBe('you');
  });

for (const reason of ['turns_exceeded', 'tokens_exceeded', 'max_turns', 'timeout'])
  test(`${reason}: continued once, then the owner`, async () => {
    const p = await automationProject(h);
    const card = await h.card();
    const status = reason === 'timeout' ? 'timed_out' : 'failed';
    for (let i = 0; i < 2; i++) await p.fail(reason, status);
    expect(h.runsOf(card.id)).toHaveLength(2);
    expect((await p.state(card.id)).id).toBe('you');
  });

test('usage limit twenty times in a row: then the owner', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const retry_at = '2026-01-01T00:00:00.000Z';
  for (let i = 0; i < 21; i++) {
    const run = await p.start();
    await p.end(
      run,
      { status: 'failed', exit_reason: 'usage_limit', retry_at, result: null },
      false,
    );
    await p.sweep();
  }
  expect(h.runsOf(card.id)).toHaveLength(21);
  expect((await p.state(card.id)).id).toBe('you');
}, 60_000);

test('a cost limit is never repeated', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.fail('budget_exceeded');
  expect(h.runsOf(card.id)).toHaveLength(1);
  expect((await p.state(card.id)).id).toBe('you');
});

test('a configuration error is for the owner at once', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.fail('agent_login_missing');
  expect(h.runsOf(card.id)).toHaveLength(1);
  expect((await p.state(card.id)).id).toBe('you');
});

test('no card gets more than ten automatic runs without the owner', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const url = await p.open('runlane/a');
  p.repos.settings.setValue(RUNS_PER_CARD_KEY, 50);
  // Success resets the counters of failures, so only the absolute limit ends this.
  for (let i = 0; i < 10; i++) {
    await p.work({ pr_url: url, revision: sha, tests });
    const m = p.repos.automation.byCard(card.id)!;
    p.repos.automation.update(m.id, { intent: { ...m.intent, resume: { text: 'weiter' } } });
  }
  await p.sweep();
  expect(h.runsOf(card.id).length, p.intent(card.id).reason).toBe(10);
  expect((await p.state(card.id)).code).toBe('run_limit');
});

test('changed project settings of the owner do not stop the order', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  await h.api('PATCH', '/api/projects/demo', { defaults: { max_parallel_runs: 2 } });
  await p.sweep();
  expect((await p.state(card.id)).id).toBe('wait');
});

test('pause and back leaves no history and hides neither a run nor a finished request', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  const waiting = await h.card();
  await p.sweep();
  const history = () => h.events(waiting.id).filter((e) => e.type === 'automation.status').length;
  const before = history();
  await p.save({ ...upToPr, paused: true });
  await p.sweep();
  expect((await p.state(card.id)).id).toBe('merge');
  expect(await p.state(waiting.id)).toMatchObject({ id: 'hold', code: 'paused' });
  await p.save(upToPr);
  await p.sweep();
  expect((await p.state(waiting.id)).id).toBe('wait');
  expect(history()).toBeLessThanOrEqual(before + 1);
});

test('a review that did not finish: its serious findings count, the review asks nobody', async () => {
  const p = await automationProject(h, { ...upToPr, review: true });
  const card = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  const review = await p.start();
  await p.end(review, {
    status: 'failed',
    exit_reason: 'not_completed',
    result: {
      summary: 'x',
      completed: false,
      missing: 'Karte nicht lesbar',
      findings: [finding('major')],
    },
  });
  await p.sweep();
  expect(h.columnOf(review.card_id)).toBe('Erledigt');
  expect(h.runsOf(card.id)).toHaveLength(2);
});

test('a review whose shell broke off is tried again', async () => {
  const p = await automationProject(h, { ...upToPr, review: true });
  await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  const review = await p.start();
  p.repos.cardEvents.create({
    card_id: review.card_id,
    actor: 'system',
    type: 'external_started',
    payload: { run_id: review.id, tool: 'runner.shell-or-git', fingerprint: 'x' },
  });
  await p.end(review, { status: 'failed', exit_reason: 'not_completed', result: null });
  await p.sweep();
  expect(h.runsOf(review.card_id)).toHaveLength(2);
});

test('a pull request that could not be linked never counts as done', async () => {
  const p = await automationProject(h);
  const card = await h.card({ body: 'Prüfe #77' });
  await p.work({
    no_changes: true,
    pull_requests: [{ number: 77, action: 'merge' }],
  });
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ id: 'you', code: 'pr_missing' });
});

test('a card without a place yet says so and leaves the column of the owner', async () => {
  const p = await automationProject(h);
  await h.card();
  await p.start();
  const next = await h.card({ column_id: h.column('Wartet auf dich') });
  p.repos.cardEvents.create({
    card_id: next.id,
    actor: 'system',
    type: 'moved',
    payload: { to_column_id: h.column('Wartet auf dich') },
  });
  await p.sweep();
  expect(h.columnOf(next.id)).toBe('Bereit');
  expect(await p.state(next.id)).toMatchObject({ id: 'wait', needsYou: false });
  await p.save({ ...upToPr, paused: true });
  expect(await p.state(next.id)).toMatchObject({ id: 'hold', code: 'paused' });
});

test('a task that is no code but opened a pull request waits for its merge', async () => {
  const p = await automationProject(h);
  const card = await h.card({ kind: 'action' });
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ id: 'merge', code: 'merge_yours' });
  expect(h.columnOf(card.id)).toBe('Review');
});

test('a review that is cancelled with its card does not stay on the board', async () => {
  const p = await automationProject(h, { ...upToPr, review: true });
  const card = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  const asked = p.repos.cardEvents.listByCard(card.id).find((e) => e.type === 'review_requested')!;
  await p.command(card.id, 'complete', { confirm: true });
  expect(h.columnOf(String(asked.payload.review_card_id))).toBe('Erledigt');
});

test('the pull request of a task that is no code is merged like any other', async () => {
  const p = await automationProject(h, { ...toMerge, review: false });
  const card = await h.card({ kind: 'action' });
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  await p.sweep();
  await p.sweep();
  expect(p.merged).toHaveLength(1);
  expect(h.columnOf(card.id)).toBe('Erledigt');
});
