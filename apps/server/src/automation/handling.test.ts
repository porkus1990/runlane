/** One test per action of the owner: it always wins, and the order follows. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { updateCard } from '../board/cards.ts';
import { gitService } from '../git/service.ts';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import { automationProject, sha, upToPr } from '../testing/automation.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
}, 30_000);
afterEach(async () => {
  await h.close();
});

const open = (id: string) => h.service.openRun(id);

test('"done" ends the order and satisfies what waits for the card', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  const next = await h.card({ depends_on: [card.id] });
  await p.sweep();
  expect(h.runsOf(next.id)).toHaveLength(0);
  await p.command(card.id, 'complete');
  expect(p.intent(card.id)).toMatchObject({ state: 'done', reason: 'completed' });
  expect(h.columnOf(card.id)).toBe('Erledigt');
  await p.sweep();
  expect(h.runsOf(next.id)).toHaveLength(1);
});

test('"done" asks first while an agent works, then stops it', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.start();
  const refused = await p.command(card.id, 'complete', {}, 409);
  expect(refused.error).toMatchObject({ code: 'automation.confirm_complete' });
  expect(open(card.id)).toBeDefined();
  await p.command(card.id, 'complete', { confirm: true });
  expect(h.runsOf(card.id)[0]!.status).toBe('cancelled');
  expect(h.columnOf(card.id)).toBe('Erledigt');
});

test('dragging to "done" is the same, the open pull request stays open', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  const refused = await p.move(card.id, 'Erledigt', {}, 409);
  expect(refused.error).toMatchObject({
    code: 'automation.confirm_complete',
    details: { open_pr: true },
  });
  await p.move(card.id, 'Erledigt', { confirm: true });
  expect(p.intent(card.id)).toMatchObject({ state: 'done', reason: 'completed' });
  expect(p.provider.pulls[0]!.state).toBe('open');
});

test('"continue" after a success: same branch and session, with the owner’s words', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  await p.command(card.id, 'continue', { text: 'Bitte auch die Hilfe.' });
  const [first, second] = h.runsOf(card.id);
  expect(second).toMatchObject({ parent_run_id: first!.id, status: 'queued' });
  const run = await p.start();
  expect(run.prompt).toContain('Bitte auch die Hilfe.');
});

test('a hint starts at once', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  const [last] = h.runsOf(card.id);
  await h.api('POST', `/api/runs/${last!.id}/messages`, { text: 'Noch etwas', mode: 'after' });
  expect(open(card.id)).toBeDefined();
});

test('a comment starts nothing and counts in the next run', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  await h.api('POST', `/api/cards/${card.id}/comments`, { body: 'Nur eine Notiz' });
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(1);
  await p.command(card.id, 'continue');
  expect((await p.start()).prompt).toContain('Nur eine Notiz');
});

test('an answer lets the run go on, "let the agent decide" answers for the owner', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const ask = async () => {
    const run = await p.start();
    h.service.askUser(run.id, 'Wie?');
    await p.end(run, { result: { summary: 'Frage' } }, false);
    await p.sweep();
  };
  await ask();
  await ask();
  expect((await p.state(card.id)).code).toBe('question');
  await p.command(card.id, 'let_decide');
  expect(h.runsOf(card.id)).toHaveLength(3);
});

test('editing without a run: the order takes the new text', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  await h.api('PATCH', `/api/cards/${card.id}`, { body: 'Neuer Text' });
  await p.sweep();
  expect((await p.state(card.id)).code).toBe('open_points');
  await p.command(card.id, 'continue');
  expect((await p.start()).prompt).toContain('Neuer Text');
});

test('labels, priority and due date never change an order', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  await h.api('PATCH', `/api/cards/${card.id}`, { labels: ['neu'], priority: 'hoch' });
  updateCard(p.ctx, card.id, { labels: ['von', 'außen'] }, 'system');
  await p.sweep();
  expect((await p.state(card.id)).id).toBe('wait');
  expect(open(card.id)).toBeDefined();
});

test('editing during a run: it stays valid and one more run follows per version', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const run = await p.start();
  await h.api('PATCH', `/api/cards/${card.id}`, { body: 'Erweitert' });
  await p.end(run, { result: { summary: 'Fertig', completed: true, no_changes: true } });
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(2);
  expect(h.runsOf(card.id)[1]!.parent_run_id).toBe(run.id);
  await p.work({ no_changes: true });
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(2);
  expect(p.intent(card.id).state).toBe('done');
});

test('dragging to "ready" is "continue"; with a run open nothing happens', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  await p.move(card.id, 'Bereit');
  expect(open(card.id)).toBeDefined();
  expect(h.columnOf(card.id)).toBe('Bereit');
  expect((await p.state(card.id)).id).toBe('wait');
  await p.move(card.id, 'Umsetzung');
  expect(h.runsOf(card.id)).toHaveLength(2);
});

test('dragging to "waiting" puts the card aside until it is continued', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const run = await p.start();
  await p.move(card.id, 'Wartet auf dich');
  expect(open(card.id)?.status).toBe('running');
  await p.end(run, { status: 'failed', exit_reason: 'publish_failed', result: null }, false);
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(1);
  expect(h.columnOf(card.id)).toBe('Wartet auf dich');
  await p.command(card.id, 'continue');
  expect(h.runsOf(card.id)).toHaveLength(2);
});

test('a card put into "ideas" before it has an order is left alone', async () => {
  const p = await automationProject(h);
  const card = await h.card({ column_id: h.column('Ideen') });
  for (const name of ['Bereit', 'Ideen'])
    await h.api('POST', `/api/cards/${card.id}/move`, { column_id: h.column(name) });
  await p.sweep();
  expect(h.runsOf(card.id)).toHaveLength(0);
});

test('dragging to "review" only changes the view', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.work({ completed: false, missing: 'x' });
  await p.sweep();
  await p.move(card.id, 'Review');
  expect(h.runsOf(card.id)).toHaveLength(1);
  expect(h.columnOf(card.id)).toBe('Review');
});

test('a merge on the host cancels rework and review and finishes the card', async () => {
  const p = await automationProject(h, { ...upToPr, review: true });
  const card = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests: { command: 'test', passed: false } });
  await p.sweep();
  expect(open(card.id)).toBeDefined();
  p.provider.merge(1);
  await gitService(p.ctx).sync();
  await p.sweep();
  expect(open(card.id)).toBeUndefined();
  expect(p.intent(card.id)).toMatchObject({ state: 'done', reason: 'merged' });
  expect(h.columnOf(card.id)).toBe('Erledigt');
});

test('a pull request closed on the host is for the owner, the card stays with him', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  p.provider.close(1);
  await gitService(p.ctx).sync();
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ id: 'you', code: 'pr_closed' });
  expect(h.columnOf(card.id)).toBe('Wartet auf dich');
  expect(h.runsOf(card.id)).toHaveLength(1);
});

test('cancel: "stopped by you", and nothing starts again', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const run = await p.start();
  await h.api('POST', `/api/runs/${run.id}/cancel`);
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ id: 'you', code: 'stopped' });
  expect(h.columnOf(card.id)).toBe('Wartet auf dich');
  expect(h.runsOf(card.id)).toHaveLength(1);
});

test('stop of the order: "stopped by you", "continue" takes it up again', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  await p.command(card.id, 'revoke');
  expect(await p.state(card.id)).toMatchObject({ id: 'you', code: 'stopped' });
  await p.command(card.id, 'continue');
  expect(open(card.id)).toBeDefined();
});

test('archiving ends the order and stops the run', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.start();
  await h.api('PATCH', `/api/cards/${card.id}`, { archived: true });
  expect(open(card.id)).toBeUndefined();
  expect(p.intent(card.id).state).toBe('revoked');
});

test('automation off: nothing starts, the orders rest and the cards are free', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  await p.save({ ...upToPr, mode: 'off' });
  await p.sweep();
  expect(open(card.id)).toBeUndefined();
  expect(await p.state(card.id)).toBeNull();
  await p.move(card.id, 'Erledigt');
  expect(h.columnOf(card.id)).toBe('Erledigt');
});

test('automation on again: resting orders go on', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  await p.save({ ...upToPr, mode: 'off' });
  await p.save(upToPr);
  await p.sweep();
  expect(open(card.id)).toBeDefined();
  expect((await p.state(card.id)).id).toBe('wait');
});

test('a change of the task by someone else is for the owner, with the name', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  await p.sweep();
  updateCard(p.ctx, card.id, { body: 'Fremd geändert' }, 'agent:fremd');
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ id: 'you', code: 'changed', by: 'agent:fremd' });
});

test('an open plugin action is decided first, before "done" or "continue"', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const run = await p.start();
  p.repos.cardEvents.create({
    card_id: card.id,
    actor: 'system',
    type: 'external_started',
    payload: { run_id: run.id, tool: 'gmail.send', fingerprint: 'f' },
  });
  await p.end(run, { status: 'failed', exit_reason: 'external_unknown', result: null }, false);
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({
    id: 'you',
    code: 'external_unknown',
    primary: 'confirm_performed',
    secondary: [],
  });
  const done = await p.command(card.id, 'complete', {}, 409);
  expect(done.error.code).toBe('runs.external_unknown');
  const on = await p.command(card.id, 'continue', {}, 409);
  expect(on.error.code).toBe('runs.external_unknown');
  expect(h.runsOf(card.id)).toHaveLength(1);
});

test('an approval asks for a decision and is never left to the agent', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const run = await p.start();
  const request = { hash: 'h1' };
  h.service.requestApproval(run.id, { kind: 'plan', title: 'Plan', text: 'So.', request });
  await p.end(run, {}, false);
  await p.sweep();
  const state = await p.state(card.id);
  expect(state).toMatchObject({ id: 'ask', code: 'approval', primary: 'decide' });
  expect(state.secondary).not.toContain('let_decide');
  expect(h.columnOf(card.id)).toBe('Wartet auf dich');
});

test('editing while a question is open: it can still be answered', async () => {
  const p = await automationProject(h);
  const card = await h.card();
  const ask = async () => {
    const run = await p.start();
    h.service.askUser(run.id, 'Wie?');
    await p.end(run, { result: { summary: 'Frage' } }, false);
    await p.sweep();
    return run;
  };
  await ask();
  const run = await ask();
  await h.api('PATCH', `/api/cards/${card.id}`, { body: 'Genauer' });
  await p.sweep();
  expect((await p.state(card.id)).code).toBe('question');
  const question = p.repos.cardComments.listByCard(card.id).findLast((c) => c.kind === 'question')!;
  await h.api('POST', `/api/runs/${run.id}/input`, { text: 'So', question_id: question.id });
  expect(open(card.id)).toBeDefined();
});

test('merge by Runlane cancels the rework that still waits and finishes the card', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  await p.command(card.id, 'continue');
  expect(open(card.id)).toBeDefined();
  // While it waits, the card stands with its open pull request in "Review".
  expect(h.columnOf(card.id)).toBe('Review');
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
  expect(reply.statusCode, reply.body).toBe(204);
  await p.sweep();
  expect(open(card.id)).toBeUndefined();
  expect(p.intent(card.id)).toMatchObject({ state: 'done', reason: 'merged' });
});

test('an agent that is not signed in is for the owner, not a wait', async () => {
  const p = await automationProject(h, { ...upToPr, executor: 'claude-code' });
  const card = await h.card({ agent_config: { executor: 'claude-code' } });
  // Connected, with git, but without a signed-in agent.
  const host = h.host(['claude-code']);
  p.repos.runners.update(host.id, {
    capabilities: { ...host.capabilities, tools: ['git'] },
  });
  await p.sweep();
  expect(await p.state(card.id)).toMatchObject({ id: 'you', code: 'agent_login' });
});

test('an order without budget is for the owner, not a wait', async () => {
  // Outside tests no executor is free of charge.
  vi.stubEnv('NODE_ENV', 'production');
  const p = await automationProject(h, { ...upToPr, budget_usd: 0 });
  const card = await h.card();
  await p.sweep();
  vi.unstubAllEnvs();
  expect(await p.state(card.id)).toMatchObject({ id: 'you', code: 'order_budget' });
});

test('the overview carries the state next to the old fields', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  const workspace = await h.api('GET', '/api/workspace?view=overview');
  const rows = JSON.stringify(workspace);
  expect(rows).toContain('"code":"merge_yours"');
  expect(rows).toContain(card.id);
});

test('several cards to "done": refused without a yes, done with it', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  const action = { type: 'move', column_id: h.column('Erledigt') };
  const send = (extra: object) =>
    h.api('POST', '/api/projects/demo/cards/bulk', {
      ids: [card.id],
      action: { ...action, ...extra },
    });
  expect((await send({})).results[0]).toMatchObject({ status: 'skipped', reason: 'refused' });
  expect((await send({ confirm: true })).results[0]).toMatchObject({ status: 'changed' });
  expect(p.intent(card.id)).toMatchObject({ state: 'done', reason: 'completed' });
});

test('"needs you" lists and counts exactly the cards whose state asks for a person', async () => {
  const p = await automationProject(h);
  const { card } = await p.finished();
  const quiet = await h.card({ depends_on: [card.id] });
  await p.sweep();
  expect((await p.state(card.id)).needsYou).toBe(true);
  expect((await p.state(quiet.id)).needsYou).toBe(false);
  const counts = await h.api('GET', '/api/workspace?view=counts');
  expect(counts).toMatchObject({ count: 1, waiting_count: 1 });
  const overview = await h.api('GET', '/api/workspace?view=overview');
  expect(overview.rows.map((r: unknown[]) => r[0])).toEqual([card.id]);
  expect(overview.waiting.map((r: unknown[]) => r[0])).toEqual([quiet.id]);
  // Stopped by the owner: the order rests, the card still asks for a decision.
  await p.command(quiet.id, 'revoke');
  expect((await p.state(quiet.id)).needsYou).toBe(true);
  expect((await h.api('GET', '/api/workspace?view=counts')).count).toBe(2);
});
