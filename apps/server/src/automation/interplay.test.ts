/** Pause, putting aside, switching off and changes by others must not lose or block a card. */
import { ProviderError } from '@runlane/providers';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createCard, updateCard } from '../board/cards.ts';
import { settleEndedReviews } from './place.ts';
import { automationProject, sha, tests, toMerge, upToPr } from '../testing/automation.ts';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
}, 30_000);
afterEach(async () => {
  await h.close();
});
type P = Awaited<ReturnType<typeof automationProject>>;
const post = async (url: string, payload: object, status = 200) => {
  const reply = await h.app.inject({ method: 'POST', url, payload, cookies: h.cookies });
  expect(reply.statusCode, reply.body).toBe(status);
};
/** Asks twice: the first question goes back to the agent, the second is for the owner. */
async function ask(p: P) {
  for (let i = 0; ; i++) {
    const run = await p.start();
    h.service.askUser(run.id, 'Wie?');
    await p.end(run, { result: { summary: 'Frage' } }, false);
    await p.sweep();
    if (i === 1) return run;
  }
}
const answer = (p: P, card: string, run: string) => {
  const question = p.repos.cardComments.listByCard(card).findLast((c) => c.kind === 'question')!;
  return post(`/api/runs/${run}/input`, { text: 'So', question_id: question.id });
};
const foreign = (p: P, card: string) =>
  updateCard(p.ctx, card, { body: 'fremd geändert' }, 'agent:fremd');

test('a waiting run of a card put aside keeps no place, "continue" lets it go', async () => {
  const p = await automationProject(h);
  const a = await h.card();
  await p.sweep();
  const b = await h.card();
  await p.move(a.id, 'Ideen');
  await p.sweep();
  expect((await p.start()).card_id).toBe(b.id);
  await p.command(a.id, 'continue');
  expect(p.intent(a.id).held).toBeUndefined();
  expect(h.runsOf(a.id)).toHaveLength(1);
});

test('a wish to go on that cannot run does not keep new cards waiting', async () => {
  const p = await automationProject(h);
  const a = await h.card();
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  await h.card();
  const other = await p.start();
  await p.command(a.id, 'continue');
  foreign(p, a.id);
  await p.end(other, { result: { summary: 'F', completed: true, no_changes: true } });
  const c = await h.card();
  await p.sweep();
  expect(await p.state(a.id)).toMatchObject({ code: 'changed' });
  expect(h.runsOf(c.id)).toHaveLength(1);
});

test('a result that comes in during a pause is reviewed and merged after it', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  const url = await p.open('runlane/a');
  const run = await p.start();
  await p.save({ ...toMerge, paused: true });
  await p.end(run, {
    result: { summary: 'F', completed: true, pr_url: url, revision: sha, tests },
  });
  await p.sweep();
  expect(await h.service.claim(p.runner())).toBeNull();
  await p.save(toMerge);
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([1]);
  expect(h.columnOf(card.id)).toBe('Erledigt');
});

test('red tests that come in during a pause are repaired after it', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const url = await p.open('runlane/a');
  const run = await p.start();
  await p.save({ ...upToPr, paused: true });
  const red = { command: 'test', passed: false, output: 'x' };
  await p.end(run, {
    result: { summary: 'F', completed: true, pr_url: url, revision: sha, tests: red },
  });
  await p.sweep();
  expect((await p.state(card.id)).needsYou).toBe(false);
  await p.save(upToPr);
  expect((await p.start()).card_id).toBe(card.id);
});

test('a question can be answered during a pause; the agent goes on after it', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const run = await ask(p);
  await p.save({ ...upToPr, paused: true });
  await answer(p, card.id, run.id);
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ id: 'hold', code: 'paused' });
  expect(await h.service.claim(p.runner())).toBeNull();
  await p.save(upToPr);
  expect((await p.start()).card_id).toBe(card.id);
});

test('the owner’s answer accepts a change by somebody else', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const run = await ask(p);
  foreign(p, card.id);
  await p.sweep();
  await answer(p, card.id, run.id);
  expect((await p.start()).card_id).toBe(card.id);
});

test('an approval can be given during a pause and after a change', async () => {
  for (const paused of [true, false]) {
    const p = await automationProject(h);
    const card = await h.card();
    const run = await p.start();
    const request = { kind: 'plan', title: 'Plan', text: 'So.', request: { hash: 'h1' } } as const;
    const { id } = h.service.requestApproval(run.id, request);
    await p.end(run, {}, false);
    if (paused) await p.save({ ...upToPr, paused });
    else foreign(p, card.id);
    await p.sweep();
    const { hash } = (await h.api('GET', '/api/approvals/' + id)).approval.request;
    await post(`/api/approvals/${id}/decision`, { decision: 'approved', hash });
    if (paused) await p.save(upToPr);
    const next = await p.start();
    expect(next.card_id).toBe(card.id);
    await p.end(next, { result: { summary: 'F', completed: true, no_changes: true } });
    await p.sweep();
  }
});

test('put aside stays put aside when the automation is switched off and on', async () => {
  const p = await automationProject(h);
  const a = await h.card();
  await p.sweep();
  await p.move(a.id, 'Wartet auf dich');
  await p.save({ ...upToPr, mode: 'off' });
  const b = await h.card();
  await p.save(upToPr);
  await p.sweep();
  await p.save({ ...upToPr, mode: 'off' });
  await p.move(b.id, 'Wartet auf dich');
  await p.save(upToPr);
  await p.sweep();
  for (const { id } of [a, b]) {
    expect(h.columnOf(id)).toBe('Wartet auf dich');
    expect(await p.state(id)).toMatchObject({ code: 'held' });
  }
});

test('work done by hand while the automation was off counts, and is reviewed', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  await p.save({ ...toMerge, mode: 'off' });
  await post(`/api/cards/${card.id}/runs`, {}, 201);
  const { run } = (await h.service.claim(p.runner()))!;
  await h.running(p.runner(), run);
  const url = await p.open('runlane/a');
  await p.end(run, {
    result: { summary: 'F', completed: true, pr_url: url, revision: sha, tests },
  });
  await p.save(toMerge);
  await p.sweep();
  expect(p.merged).toEqual([]);
  expect(await p.state(card.id)).toMatchObject({ code: 'review_pending' });
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([1]);
});

test('four eyes also hold for pull requests a card asks to merge', async () => {
  const p = await automationProject(h, { ...toMerge, review: false });
  h.defaults({ four_eyes: true });
  await p.save({ ...toMerge, review: false });
  await p.open('fremd');
  const card = await h.card({ kind: 'action', body: 'Merge #1' });
  await p.work({ pull_requests: [{ number: 1, action: 'merge' }] });
  await p.sweep();
  expect(p.merged).toEqual([]);
  expect(await p.state(card.id)).toMatchObject({ code: 'merge_forbidden' });
});

test('putting a card aside while its checks are read stops the merge', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  const review = await p.start();
  const read = p.provider.listChecks.bind(p.provider);
  let moved = false;
  p.provider.listChecks = async (...args) => {
    const list = await read(...args);
    if (!moved) {
      moved = true;
      await post(`/api/cards/${card.id}/move`, { column_id: h.column('Wartet auf dich') });
    }
    return list;
  };
  await p.end(review, { result: { summary: 'ok', completed: true, findings: [] } });
  await p.sweep();
  expect(moved).toBe(true);
  expect(p.merged).toEqual([]);
});

test('without a repository a card is commissioned once, not every second', async () => {
  const p = await automationProject(h);
  for (const r of p.repos.projectRepos.listByProject(p.id)) p.repos.projectRepos.delete(r.id);
  const card = await h.card();
  for (let i = 0; i < 3; i++) await p.sweep();
  const orders = h.events(card.id).filter((e) => e.type === 'automation.commissioned');
  expect(orders).toHaveLength(1);
});

test('no "merge" while checks run, no "continue" after the permission has expired', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  const { pr } = p.repos.cards.get(card.id)!;
  p.repos.cards.update(card.id, { pr: { ...pr!, checks: 'pending' } });
  await p.sweep();
  const { primary, secondary } = await p.state(card.id);
  expect([primary, ...secondary]).not.toContain('merge');
  await p.save({ ...upToPr, valid_until: new Date(Date.now() + 300).toISOString() });
  await new Promise((done) => setTimeout(done, 400));
  await p.sweep();
  const refused = await p.command(card.id, 'continue', {}, 409);
  expect(refused.error.code).toBe('automation.expired');
});

test('a change the owner accepted is no reason to stop when the settings change', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  foreign(p, card.id);
  await p.sweep();
  await p.command(card.id, 'continue');
  await h.api('PATCH', '/api/projects/demo', { defaults: { max_parallel_runs: 2 } });
  await p.sweep();
  expect((await p.start()).card_id).toBe(card.id);
});

test('a finished card dragged back to work goes on under its order', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ no_changes: true });
  await p.sweep();
  expect(h.columnOf(card.id)).toBe('Erledigt');
  await p.move(card.id, 'Umsetzung');
  expect(h.runsOf(card.id)).toHaveLength(2);
  expect(await p.state(card.id)).not.toBeNull();
});

test('an old review of a finished card does not wait for the owner', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  const review = await p.work({ findings: [] });
  await p.sweep();
  expect(p.intent(card.id).state).toBe('done');
  p.repos.cards.update(review.card_id, { column_id: h.column('Wartet auf dich') });
  settleEndedReviews(p.ctx);
  expect(h.columnOf(review.card_id)).toBe('Erledigt');
});

test('an expired approval goes on after a change by somebody else', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const run = await p.start();
  const request = { kind: 'plan', title: 'Plan', text: 'So.', request: { hash: 'h1' } } as const;
  const { id } = h.service.requestApproval(run.id, request);
  await p.end(run, {}, false);
  foreign(p, card.id);
  await p.move(card.id, 'Wartet auf dich');
  p.repos.approvals.update(id, { status: 'expired' });
  await post(`/api/approvals/${id}/resume`, {});
  expect((await p.start()).card_id).toBe(card.id);
});

test('another owner takes over an order whose owner is gone', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  p.repos.automation.update(p.repos.automation.byCard(card.id)!.id, { owner: 'user:gone' });
  await p.sweep();
  await p.command(card.id, 'continue');
  expect((await p.start()).card_id).toBe(card.id);
});

test('words given to a waiting run that was put aside reach the agent', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  for (const text of ['Nimm die blaue Farbe.', 'Doch lieber die grüne.']) {
    await p.move(card.id, 'Ideen');
    await p.command(card.id, 'continue', { text });
    const run = await p.start();
    expect(run.prompt).toContain(text);
    await p.end(run, { result: { summary: 'F', completed: false, missing: 'x' } });
    await p.sweep();
    await p.command(card.id, 'continue');
  }
});

test('a stopped card is counted wherever it is put', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  await p.command(card.id, 'revoke');
  await p.move(card.id, 'Ideen');
  expect(await p.state(card.id)).toMatchObject({ code: 'stopped', needsYou: true });
  expect((await h.api('GET', '/api/workspace?view=counts')).count).toBe(1);
});

test('a result is reviewed once, also when the automation is switched on later', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card({ agent_config: { executor: 'fake', review_after_success: 'same' } });
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  await p.save({ ...toMerge, mode: 'off' });
  await post(`/api/cards/${card.id}/runs`, {}, 201);
  const { run } = (await h.service.claim(p.runner()))!;
  await h.running(p.runner(), run);
  const url = await p.open('runlane/a');
  await p.end(run, {
    result: { summary: 'F', completed: true, pr_url: url, revision: sha, tests },
  });
  await p.save(toMerge);
  await p.sweep();
  expect(h.events(card.id).filter((e) => e.type === 'review_requested')).toHaveLength(1);
});

test('the owner’s own edit accepts what somebody else changed before', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  foreign(p, card.id);
  await h.api('PATCH', `/api/cards/${card.id}`, { body: 'So ist es richtig.' });
  await h.api('PATCH', '/api/projects/demo', { defaults: { max_parallel_runs: 2 } });
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ code: 'open_points' });
});

test('a repository the agent named wrongly starts no new runs', async () => {
  const p = await automationProject(h, { ...toMerge, review: false });
  const card = await h.card({ kind: 'action', body: 'Merge #1' });
  await p.work({ pull_requests: [{ number: 1, repo: 'andere/quelle', action: 'merge' }] });
  for (let i = 0; i < 3; i++) await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(1);
  expect(await p.state(card.id)).toMatchObject({ code: 'repository' });
});

test('a follow-up card works in the repository it names, also after a wrong start', async () => {
  const p = await automationProject(h);
  const [main] = p.repos.projectRepos.listByProject(p.id);
  const { id: _i, created_at: _c, updated_at: _u, ...rest } = main!;
  const app = p.repos.projectRepos.create({ ...rest, name: 'demo-app', primary: false });
  const origin = await h.card({ kind: 'research' });
  const run = await p.start();
  const project = p.repos.projects.get(p.id)!;
  const follow = (repo_id?: string) =>
    createCard(
      p.ctx,
      project,
      {
        title: 'Teil',
        body: `Repository: test/demo-app.\n\nPasst zu ${main!.name}.`,
        column_id: h.column('Ideen'),
        ...(repo_id && { agent_config: { executor: 'fake', repo_id } }),
      },
      `agent:${run.id}`,
    );
  await p.end(run, { result: { summary: 'F', completed: true, no_changes: true } });
  const fresh = follow();
  const first = await p.start();
  expect(first.card_id).toBe(fresh.id);
  expect(p.repos.cards.get(fresh.id)!.agent_config.repo_id).toBe(app.id);
  // As if it had been started in the main repository before.
  p.repos.cards.update(fresh.id, { agent_config: { executor: 'fake', repo_id: main!.id } });
  await p.end(first, { result: { summary: 'F', completed: false, missing: 'falsches Repo' } });
  const second = await p.start();
  expect(second.card_id).toBe(fresh.id);
  expect(p.repos.cards.get(fresh.id)!.agent_config.repo_id).toBe(app.id);
  await p.end(second, { result: { summary: 'F', completed: false, missing: 'x' } });
  for (let i = 0; i < 3; i++) await p.sweep();
  expect(h.runsOf(fresh.id)).toHaveLength(2);
  expect(h.runsOf(origin.id)).toHaveLength(1);
});

test('a card put aside stays aside, whatever its last run said', async () => {
  const p = await automationProject(h);
  const card = await h.card({ kind: 'action' });
  const run = await p.start();
  await p.move(card.id, 'Wartet auf dich');
  await p.end(run, {
    result: { summary: 'F', completed: false, missing: 'Diese Karte braucht den Typ Code.' },
  });
  for (let i = 0; i < 3; i++) await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(1);
});

test('running checks of the host hold up no merge, red ones do', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  const url = await p.open('runlane/a');
  p.provider.setChecks(sha, [{ name: 'ci', url: null, state: 'pending' }]);
  await p.work({ pr_url: url, revision: sha, tests });
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([1]);
  expect(p.intent(card.id).state).toBe('done');
});

test('a protected branch that insists on running checks is tried again later', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  const url = await p.open('runlane/a');
  p.provider.setChecks(sha, [{ name: 'ci', url: null, state: 'pending' }]);
  p.provider.mergePullRequest = async () => {
    throw new ProviderError('rejected', 'required checks', 405);
  };
  await p.work({ pr_url: url, revision: sha, tests });
  await p.work({ findings: [] });
  await p.sweep();
  expect(p.merged).toEqual([]);
  // Neither a conflict for the agent nor a question for the owner.
  expect(h.runsOf(card.id)).toHaveLength(1);
  expect(p.intent(card.id)).toMatchObject({ state: 'review', reason: 'checks_pending' });
});

test('a conflict goes back to the agent, also while checks of the host run', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  const url = await p.open('runlane/a');
  p.provider.setChecks(sha, [{ name: 'ci', url: null, state: 'pending' }]);
  const get = p.provider.getPullRequest.bind(p.provider);
  p.provider.getPullRequest = async (...args) => ({ ...(await get(...args)), conflicting: true });
  p.provider.mergePullRequest = async () => {
    throw new ProviderError('rejected', 'conflict', 405);
  };
  await p.work({ pr_url: url, revision: sha, tests });
  await p.work({ findings: [] });
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(2);
});

test('research that lacks a terminal goes on as code, once, under every standing order', async () => {
  for (const policy of [upToPr, toMerge]) {
    const p = await automationProject(h, policy);
    const card = await h.card({ kind: 'research' });
    await p.work({ completed: false, missing: 'Bash ist in dieser Sitzung deaktiviert.' });
    for (let i = 0; i < 3; i++) await p.sweep();
    expect(h.runsOf(card.id)).toHaveLength(2);
    expect(p.repos.cards.get(card.id)!.kind).toBe('code');
    await p.work({ completed: false, missing: 'Terminal: Zahlung fehlt' });
    for (let i = 0; i < 3; i++) await p.sweep();
    expect(h.runsOf(card.id)).toHaveLength(2);
    p.repos.cards.update(card.id, { archived: true });
  }
});

test('open points get one more try when Runlane may do more', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ completed: false, missing: 'Handtest' });
  for (let i = 0; i < 2; i++) await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(1);
  await p.save(toMerge);
  const again = await p.work({ completed: false, missing: 'Zahlung' });
  expect(again.card_id).toBe(card.id);
  expect(again.prompt).toContain('Alles selbst erledigen');
  for (let i = 0; i < 3; i++) await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(2);
});

test('up to the pull request, rules set again are worth one more try too', async () => {
  const p = await automationProject(h, upToPr);
  const card = await h.card();
  await p.work({ completed: false, missing: 'Handtest' });
  for (let i = 0; i < 2; i++) await p.sweep();
  await p.save({ ...upToPr, max_children: 3 });
  const again = await p.work({ completed: false, missing: 'Zahlung' });
  expect(again.card_id).toBe(card.id);
  for (let i = 0; i < 3; i++) await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(2);
});

test('a card goes on once the part it left to another card is done', async () => {
  const p = await automationProject(h, toMerge);
  const card = await h.card();
  const run = await p.start();
  const part = createCard(
    p.ctx,
    p.repos.projects.get(p.id)!,
    { title: 'App-Teil', body: 'Tu den Teil.', column_id: h.column('Ideen') },
    `agent:${run.id}`,
  );
  await p.end(run, { result: { summary: 'F', completed: false, missing: 'App-Teil' } });
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(1);
  const done = await p.work({ no_changes: true });
  expect(done.card_id).toBe(part.id);
  const again = await p.start();
  expect(again.card_id).toBe(card.id);
  expect(again.prompt).toContain('App-Teil');
  expect(again.prompt).toContain('Schon erledigte Folgekarten');
  await p.end(again, { result: { summary: 'F', completed: false, missing: 'Zahlung' } });
  for (let i = 0; i < 3; i++) await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(2);
});
