import { exceededLimit, runLimits } from '../runs/limits.ts';
import { automationMetrics } from './metrics.ts';
import { scheduler } from '../schedule/scheduler.ts';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defaultAutomationPolicy, type AutomationPolicy } from '@runlane/shared/automation';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import { unresolved } from '../runs/external.ts';
import { runService } from '../runs/service.ts';
import { tick } from './service.ts';
import { createCard, moveCard, updateCard } from '../board/cards.ts';
import { cardCreateSchema, type Card, type RunResult } from '@runlane/shared';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
});
afterEach(async () => {
  await h.close();
});
const path = '/api/projects/demo/automation';
const endpoint = (id: string) => '/api/cards/' + id + '/automation';
async function policy(patch: Partial<AutomationPolicy> = {}, status = 200) {
  const payload = { ...defaultAutomationPolicy, mode: 'pr', pickup: false, ...patch };
  const r = await h.app.inject({ method: 'PUT', url: path, payload, cookies: h.cookies });
  expect(r.statusCode, r.body).toBe(status);
  return r.json();
}
const start = (c: Card, operation_id = 'start', policy_version = 1) => ({
  action: 'start',
  policy_version,
  operation_id,
  version: 0,
  updated_at: c.updated_at,
});
function refresh() {
  const { ctx } = h.app;
  for (const m of ctx.repos.automation.inProject(ctx.repos.projects.findBySlug('demo')!.id)) {
    if (m.due) ctx.repos.automation.update(m.id, { due: '2000' });
  }
  tick(ctx);
}
test('off by default and observe do not spend, adopt old cards, or grant rights through bulk operations', async () => {
  const c = await h.card();
  const initial = await h.api('GET', path);
  expect(initial.policy.mode).toBe('off');
  await h.api('POST', endpoint(c.id), start(c, 'old', 0), 409);
  const { policy: active } = await policy({ mode: 'observe' });
  await policy({}, 409);
  const result = await h.api('POST', endpoint(c.id), start(c));
  expect(result.intent.state).toBe('observed');
  const { preview } = await h.api('POST', path + '/preview', { ...active, mode: 'pr' });
  expect(preview.active).toBe(0);
  await policy({ ...active, mode: 'pr' });
  refresh();
  expect(h.app.ctx.repos.runs.list()).toHaveLength(0);
});
test('a command survives repeated requests and a simultaneous legacy start, intervention stops an offered run', async () => {
  const c = await h.card();
  await policy();
  const request = start(c);
  for (let i = 0; i < 100; i++) await h.api('POST', endpoint(c.id), request);
  const { ctx } = h.app;
  expect(ctx.repos.runs.listByCard(c.id)).toHaveLength(1);
  await h.api('POST', endpoint(c.id), { ...request, action: 'pause' }, 409);
  await h.api('POST', '/api/cards/' + c.id + '/runs', {}, 409);
  const { intent } = await h.api('POST', endpoint(c.id), {
    ...request,
    action: 'pause',
    version: 1,
    operation_id: 'pause',
  });
  expect(intent.state).toBe('paused');
  const host = h.host();
  expect(await runService(ctx).claim(host)).toBeNull();
  await h.api('POST', endpoint(c.id), {
    ...request,
    action: 'resume',
    version: 2,
    operation_id: 'resume',
  });
  expect((await runService(ctx).claim(host))?.run.card_id).toBe(c.id);
  await h.api('POST', endpoint(c.id), {
    ...request,
    action: 'cancel',
    version: 3,
    operation_id: 'cancel',
  });
  refresh();
  expect(ctx.repos.runs.listByCard(c.id)[0]?.status).toBe('cancelled');
  expect(ctx.repos.automation.byCard(c.id)?.intent.state).toBe('revoked');
}, 30000);
test('B waits on A and starts exactly once after evidenced completion without manual moves', async () => {
  const a = await h.card({ kind: 'research' });
  const b = await h.card({ depends_on: [a.id] });
  await policy();
  const host = h.host();
  const ctx = h.app.ctx;
  const { intent } = await h.api('POST', endpoint(b.id), start(b, 'B'));
  expect(intent.reason).toBe('dependency');
  await h.api('POST', endpoint(a.id), start(a, 'A'));
  const r = (await runService(ctx).claim(host))?.run;
  expect(r?.card_id).toBe(a.id);
  await h.running(host, r!);
  await h.finish(host, r!, { result: { completed: true, summary: 'Quellen geprüft.' } });
  refresh();
  refresh();
  expect(ctx.repos.automation.byCard(a.id)?.intent.state).toBe('done');
  expect(automationMetrics(ctx)).toContain('runlane_automation_unattended_completions 1');
  expect(ctx.repos.runs.listByCard(b.id)).toHaveLength(1);
  expect((await runService(ctx).claim(host))?.run.card_id).toBe(b.id);
});
test('a missing body is only filled under the same owner grant, later task changes invalidate dispatch', async () => {
  const c = await h.card({ body: '' });
  await policy();
  const { intent } = await h.api('POST', endpoint(c.id), start(c));
  expect(intent.reason).toBe('missing_fields');
  const ctx = h.app.ctx;
  const a = ctx.repos.automation;
  updateCard(ctx, c.id, { body: 'Nachgereicht' }, a.byCard(c.id)!.owner);
  refresh();
  expect(ctx.repos.runs.listByCard(c.id)).toHaveLength(1);
  updateCard(ctx, c.id, { body: 'Andere Aufgabe' }, a.byCard(c.id)!.owner);
  expect(await runService(ctx).claim(h.host())).toBeNull();
  refresh();
  expect(a.byCard(c.id)?.intent.reason).toBe('changed');
});
test('an archive and a newer policy cannot silently release a waiting run', async () => {
  const a = await h.card();
  const b = await h.card({ depends_on: [a.id] });
  await policy();
  await h.api('POST', endpoint(b.id), start(b));
  const ctx = h.app.ctx;
  ctx.repos.cards.update(a.id, { archived: true });
  refresh();
  expect(ctx.repos.automation.byCard(b.id)?.intent.reason).toBe('dependency_missing');
  await policy({ version: 1, executor: 'claude-code' });
  refresh();
  expect(ctx.repos.automation.byCard(b.id)?.intent.reason).toBe('policy_changed');
  expect(ctx.repos.runs.listByCard(b.id)).toHaveLength(0);
});
test('no provider can start with an order budget of 0 or when the policy has been withdrawn', async () => {
  const c = await h.card({ agent_config: { executor: 'claude-code' } });
  await policy({ budget_usd: 0 });
  await h.api('POST', endpoint(c.id), start(c));
  const ctx = h.app.ctx;
  expect(ctx.repos.automation.byCard(c.id)?.intent.reason).toBe('budget');
  expect(ctx.repos.runs.listByCard(c.id)).toHaveLength(0);
  await policy({ mode: 'off', version: 1 });
  refresh();
  expect(ctx.repos.automation.byCard(c.id)?.intent.reason).toBe('policy_changed');
});
test('a confirmed convention continues once and leaves consequential questions open', async () => {
  const question = 'Welchen Paketmanager verwendet das Projekt?';
  const url = '/api/projects/demo/knowledge';
  const { entry } = await h.api('POST', url, {
    operation_id: 'new',
    action: 'create',
    content: {
      type: 'coding',
      mandatory: true,
      source: { type: 'manual', reference: 'Team' },
      title: 'FAQ: ' + question,
      text: 'pnpm',
    },
  });
  await h.api('POST', url, {
    operation_id: 'confirm',
    action: 'confirm',
    entry_id: entry.entry_id,
    base_version: 1,
  });
  const c = await h.card({ kind: 'research' });
  await policy({ mode: 'auto' });
  await h.api('POST', endpoint(c.id), start(c));
  const host = h.host();
  for (const text of [question, 'Kann ich dafür ein kostenpflichtiges Abo aktivieren?']) {
    const r = (await h.service.claim(host))!.run;
    await h.running(host, r);
    h.service.askUser(r.id, text);
    await h.finish(host, r);
    refresh();
    refresh();
    expect(h.runsOf(c.id)).toHaveLength(2);
  }
  expect(h.comments(c.id).filter((s) => s === 'pnpm')).toHaveLength(1);
  expect(h.app.ctx.repos.automation.byCard(c.id)?.intent.reason).toBe('question');
});
test('only required parts inherit a grant and the parent waits for both', async () => {
  const c = await h.card({ kind: 'research' });
  const { ctx } = h.app;
  const project = ctx.repos.projects.get(c.project_id)!;
  await policy();
  await h.api('POST', endpoint(c.id), start(c));
  const host = h.host();
  const r = (await h.service.claim(host))!.run;
  await h.running(host, r);
  const children = ['A', 'B', 'aside'].map((title) => {
    const actor = 'agent:' + r.id;
    const part = createCard(
      ctx,
      project,
      cardCreateSchema.parse({
        title,
        kind: 'research',
        body: 'Dokumentation',
        column_id: h.columns[0]!.id,
      }),
      actor,
    );
    ctx.repos.cardEvents.create({
      card_id: c.id,
      actor,
      type: 'follow_up_created',
      payload: { part_of_task: title !== 'aside', card_id: part.id },
    });
    return part.id;
  });
  const result = { completed: true, summary: 'Geprüft.' };
  await h.finish(host, r, { result });
  refresh();
  refresh();
  expect(ctx.repos.automation.byCard(c.id)?.intent.reason).toBe('children');
  expect(ctx.repos.automation.byCard(children[2]!)).toBeFalsy();
  for (let i = 0; i < 2; i++) {
    const run = (await h.service.claim(host))!.run;
    expect(children.slice(0, 2)).toContain(run.card_id);
    await h.running(host, run);
    await h.finish(host, run, { result });
    refresh();
    refresh();
    expect(ctx.repos.automation.byCard(c.id)?.intent.state).toBe(i === 0 ? 'waiting' : 'done');
  }
  expect(h.runsOf(children[2]!)).toHaveLength(0);
});
test('a one-time appointment and a concurrent click are a single order', async () => {
  const { ctx } = h.app;
  const date = Date.now() + 120000;
  const c = await h.card({ kind: 'research', schedule: { at: new Date(date).toISOString() } });
  const schedule = scheduler(ctx);
  schedule.sync();
  await policy();
  const request = start(c);
  await Promise.all([
    h.api('POST', endpoint(c.id), request),
    h.api('POST', endpoint(c.id), request),
  ]);
  expect(ctx.repos.automation.byCard(c.id)?.intent.reason).toBe('scheduled');
  expect(h.runsOf(c.id)).toHaveLength(0);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(date);
    schedule.tick();
    refresh();
    schedule.tick();
    refresh();
    expect(h.runsOf(c.id)).toHaveLength(1);
    expect(h.events(c.id).filter((e) => e.type === 'schedule_fired')).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});
test('a pinned agent cannot be replaced by an idle provider and a 70 + 70 allocation cannot spend 100 twice', async () => {
  const { ctx } = h.app;
  const config = { executor: 'claude-code', max_cost_usd: 70 };
  h.defaults({ max_cost_usd: 100 });
  await policy({ executor: 'codex', budget_usd: 100 });
  const first = await h.card({ agent_config: config });
  const second = await h.card({ agent_config: config, body: '' });
  await h.api('POST', endpoint(first.id), start(first, 'first'));
  await h.api('POST', endpoint(second.id), start(second, 'second'));
  const db = ctx.repos.automation;
  const root = db.byCard(first.id)!;
  const part = db.byCard(second.id)!;
  db.update(part.id, { root_id: root.root_id });
  expect(h.runsOf(first.id)[0]?.executor).toBe('claude-code');
  expect(await h.service.claim(h.host(['codex']))).toBeNull();
  updateCard(ctx, second.id, { body: 'Zweiter Teil' }, part.owner);
  refresh();
  expect(db.byCard(second.id)?.intent.reason).toBe('budget');
  expect(h.runsOf(second.id)).toHaveLength(0);
  expect(db.spending(root.root_id).reduce((s, v) => s + v.reserved, 0)).toBe(70000000);
  expect((await h.api('GET', endpoint(first.id))).cost.reserved).toBe(70000000);
});
test.each(['todo', 'ready'] as const)(
  'the whole project is worked off without a step by a person (ready column of role %s)',
  async (role) => {
    const { ctx } = h.app;
    ctx.repos.columns.update(h.column('Bereit'), { role });
    const actor = `user:${ctx.repos.users.list()[0]!.id}` as const;
    const at = (column: string, patch: object) => h.card({ column_id: h.column(column), ...patch });
    const waiting = await at('Wartet auf dich', { kind: 'action', priority: 'hoch' });
    const idea = await at('Ideen', { kind: 'research' });
    const low = await at('Bereit', { priority: 'niedrig' });
    const high = await at('Bereit', { priority: 'hoch', body: '' });
    const done = await at('Erledigt', { priority: 'hoch' });
    const stranger = await at('Bereit', { priority: 'hoch' });
    const created = h.events(stranger.id).find((e) => e.type === 'created')!;
    ctx.repos.cardEvents.update(created.id, { actor: 'sync:x' });
    await policy({ mode: 'observe', pickup: true });
    tick(ctx);
    expect(ctx.repos.runs.list()).toHaveLength(0);
    // Without a budget nobody can suggest criteria; the card starts all the same.
    await policy({ version: 1, mode: 'auto', pickup: undefined, suggest_missing: true });
    const host = h.host();
    const finish = async (result: RunResult | null = null) => {
      refresh();
      refresh();
      expect(ctx.repos.runs.list().filter((r) => r.status === 'queued')).toHaveLength(1);
      const run = (await h.service.claim(host))!.run;
      await h.running(host, run);
      await h.finish(host, run, {
        status: result ? 'succeeded' : 'failed',
        exit_reason: result ? null : 'error',
        result,
      });
      return run.card_id;
    };
    expect(await finish()).toBe(high.id);
    expect(await finish()).toBe(low.id);
    expect(await finish()).toBe(idea.id);
    // The agent of an action finds out that code has to change: the card goes on as one.
    const missing = 'Diese Karte braucht den Typ Code.';
    expect(await finish({ summary: 'Geht so nicht.', completed: false, missing })).toBe(waiting.id);
    // No plan to approve first: calls with an effect outside are asked for one by one.
    const prompt = h.runsOf(waiting.id)[0]!.prompt;
    expect(prompt).toContain('Typ Code');
    expect(prompt).not.toContain('Erstelle zuerst einen Plan');
    expect(await finish()).toBe(waiting.id);
    expect(ctx.repos.cards.get(waiting.id)?.kind).toBe('code');
    refresh();
    refresh();
    expect(ctx.repos.runs.list()).toHaveLength(5);
    for (const c of [done, stranger]) expect(h.runsOf(c.id)).toHaveLength(0);

    // A new card starts by itself, a finished one if a person puts it back, also with others.
    const fresh = await at('Ideen', {});
    expect(await finish()).toBe(fresh.id);
    moveCard(ctx, low.id, { column_id: h.column('Ideen') }, actor);
    moveCard(ctx, low.id, { column_id: h.column('Bereit') }, actor, 'bulk');
    expect(await finish()).toBe(low.id);
  },
);
test('a runner for all projects works on orders like on runs started by hand', async () => {
  const { ctx } = h.app;
  const host = provision('claude-code');
  ctx.repos.apiTokens.update(host.token_id!, { project_id: null });
  await h.card({ agent_config: { executor: 'claude-code' } });
  await policy({ executor: 'claude-code', pickup: undefined });
  tick(ctx);
  expect((await h.service.claim(ctx.repos.runners.get(host.id)!))?.run.executor).toBe(
    'claude-code',
  );
});
test('a merge completes the card of an order, whatever its last run left open', async () => {
  const { ctx } = h.app;
  await policy({ executor: 'claude-code', pickup: undefined });
  const c = await h.card({ agent_config: { executor: 'claude-code' } });
  const host = provision('claude-code');
  refresh();
  const run = (await h.service.claim(host))!.run;
  await h.running(host, run);
  const result = { summary: 'Fast fertig', completed: false, missing: 'Tests' };
  await h.finish(host, run, { status: 'succeeded', result });
  refresh();
  const state = () => ctx.repos.automation.byCard(c.id)!.intent;
  expect(state()).toMatchObject({ state: 'decision', reason: 'open_points' });
  const pr = { url: 'https://github.com/a/b/pull/1', number: 1, checks: 'not_run' } as const;
  ctx.repos.cards.update(c.id, { pr: { ...pr, state: 'open' } });
  refresh();
  expect(state().state).toBe('decision');
  ctx.repos.cards.update(c.id, { pr: { ...pr, state: 'merged' } });
  refresh();
  expect(state()).toMatchObject({ state: 'done', reason: 'merged' });
  expect(ctx.repos.columns.get(ctx.repos.cards.get(c.id)!.column_id)?.role).toBe('done');
  expect(unresolved(h.events(c.id))).toEqual([]);
  refresh();
  expect(h.runsOf(c.id)).toHaveLength(1);
});
test('no budget means no limit, a budget of 0 stops paid runs', async () => {
  const { ctx } = h.app;
  const config = { executor: 'claude-code' };
  const { policy: saved } = await policy({ executor: 'claude-code', budget_usd: null });
  const free = await h.card({ agent_config: config });
  await h.api('POST', endpoint(free.id), start(free, 'free'));
  const run = h.runsOf(free.id)[0]!;
  expect(ctx.repos.jobs.findByRun(run.id)?.payload.soft_max_cost_usd).toBeUndefined();
  const project = ctx.repos.projects.get(free.project_id)!;
  expect(runLimits(ctx, free, project, run.id).max_cost_usd).toBeNull();
  expect(await h.service.claim(h.host(['claude-code']))).toBeNull();
  expect((await h.service.claim(provision('claude-code')))?.run.id).toBe(run.id);
  ctx.repos.runs.update(run.id, { usage: { cost_usd: 500 } });
  expect(exceededLimit(ctx, ctx.repos.runs.get(run.id)!, free, project, 500, 500)).toBeNull();

  await policy({ ...saved, budget_usd: 0 });
  const none = await h.card({ agent_config: config });
  await h.api('POST', endpoint(none.id), start(none, 'none', 2));
  expect(ctx.repos.automation.byCard(none.id)?.intent.reason).toBe('budget');
});
test('a project may allow both CLIs, while fixed choices and model restrictions take precedence', async () => {
  const host = provision('codex-cli');
  const ctx = h.app.ctx;
  await policy({ executor: 'claude-code', dual_cli: true, budget_usd: 2 });
  const order = async (id: string, agent_config: object) => {
    const c = await h.card({ agent_config: { model: 'auto', ...agent_config } });
    const { intent } = await h.api('POST', endpoint(c.id), start(c, id));
    return { intent, executor: h.runsOf(c.id)[0]?.executor };
  };
  const automatic = await order('auto', {});
  expect(automatic.executor, automatic.intent.reason).toBe('codex-cli');
  expect((await order('fixed', { executor: 'claude-code' })).executor).toBe('claude-code');
  h.defaults({ limits: { allowed_executors: ['claude-code'] } });
  expect((await order('limited', {})).executor).toBe('claude-code');
  expect((await order('forbidden', { executor: 'codex-cli' })).executor).toBeUndefined();
  ctx.repos.runners.update(host.id, { status: 'offline' });
  h.defaults({});
  expect((await order('offline', {})).executor).toBe('claude-code');
});

test('RA08 a separate grant is required for recurring work, a tick and a click share a single receipt', async () => {
  const { ctx } = h.app;
  await policy();
  const c = await h.card({
    kind: 'research',
    schedule: { cron: '0 8 * * *', tz: 'UTC', until: null },
  });
  const old = start(c);
  await h.api('POST', endpoint(c.id), old, 409);
  await h.api('POST', endpoint(c.id), { ...old, action: 'start_series' });
  const s = scheduler(ctx);
  s.sync();
  const job = ctx.repos.jobs.listByType('card.schedule').find((v) => v.payload.card_id === c.id)!;
  const due = new Date(job.run_at);
  s.tick(due);
  await Promise.resolve();
  const child = ctx.repos.cards.listByProject(c.project_id).find((x) => x.id !== c.id)!;
  expect(ctx.repos.automation.byCard(child.id)?.owner).toBe(
    ctx.repos.automation.byCard(c.id)?.owner,
  );
  await h.api('POST', '/api/cards/' + child.id + '/runs', {}, 201);
  for (let i = 0; i < 100; i++) {
    ctx.repos.jobs.update(job.id, { run_at: job.run_at });
    s.tick(due);
  }
  refresh();
  expect(h.runsOf(c.id)).toHaveLength(0);
  expect(h.runsOf(child.id)).toHaveLength(1);
  expect(h.events(c.id).filter((e) => e.type === 'schedule_child')).toHaveLength(1);
  await h.api('POST', endpoint(c.id), {
    ...old,
    version: 1,
    action: 'revoke',
    operation_id: 'stop',
  });
  s.tick(new Date(due.getTime() + 86400000));
  expect(ctx.repos.cards.get(c.id)?.schedule).toBeNull();
  expect(ctx.repos.cards.listByProject(c.project_id)).toHaveLength(2);
}, 30000);

test('RA20 a recommendation remains personal, one response is enough and a stale question cannot replay', async () => {
  const c = await h.card({ kind: 'research' });
  await policy({ mode: 'auto' });
  await h.api('POST', endpoint(c.id), start(c));
  const host = h.host();
  const run = (await h.service.claim(host))!.run;
  await h.running(host, run);
  h.service.askUser(run.id, 'Zugang erweitern?', {
    options: [
      { id: 'a', label: 'Ablehnen', answer: 'Nein', consequence: 'Kein Zugriff' },
      { id: 'b', label: 'Erlauben', answer: 'Ja' },
    ],
    recommended_option_id: 'a',
  });
  await h.finish(host, run);
  refresh();
  const { decision } = await h.api('GET', endpoint(c.id));
  expect(decision).toMatchObject({
    recommended: 'Ablehnen',
    responsible: expect.stringMatching(/^user:/),
    consequence: 'Ablehnen – Kein Zugriff',
  });
  const data = { text: 'Nein', question_id: decision.question_id, option_id: 'a' };
  const route = '/api/runs/' + run.id + '/input';
  await h.api('POST', route, { ...data, question_id: c.id }, 409);
  await h.api('POST', route, data);
  await h.api('POST', route, data, 409);
  expect(h.runsOf(c.id)).toHaveLength(2);
});

function provision(executor: 'codex-cli' | 'claude-code') {
  const runner = h.host([executor]);
  const { repos } = h.app.ctx;
  repos.apiTokens.update(runner.token_id!, {
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
  });
  return repos.runners.update(runner.id, {
    capabilities: {
      ...runner.capabilities,
      agent_auth: { [executor]: 'ready' },
      tools: ['git'],
      storage: { free_bytes: 2e9, min_bytes: 1e9 },
    },
  })!;
}

test.each(['codex-cli', 'claude-code'] as const)(
  'RA38 a suitable spare alone can take queued %s work after an outage',
  async (executor) => {
    const { ctx } = h.app;
    const pc = provision(executor);
    const noLogin = provision(executor);
    const full = provision(executor);
    const wrong = provision(executor);
    const spare = provision(executor);
    ctx.repos.runners.update(noLogin.id, {
      capabilities: { ...noLogin.capabilities, agent_auth: { [executor]: 'missing' } },
    });
    ctx.repos.runners.update(full.id, {
      capabilities: { ...full.capabilities, storage: { free_bytes: 0, min_bytes: 1000 } },
    });
    const other = ctx.repos.projects.create({ slug: 'other', name: 'Other', sort: 'b' });
    ctx.repos.apiTokens.update(wrong.token_id!, { project_id: other.id });
    await policy({ mode: 'auto', executor, budget_usd: 5 });
    const c = await h.card({ agent_config: { executor } });
    await h.api('POST', endpoint(c.id), start(c));
    ctx.repos.runners.update(pc.id, { status: 'offline' });
    for (const host of [pc, noLogin, full, wrong])
      expect(await h.service.claim(ctx.repos.runners.get(host.id)!)).toBeNull();
    const { run } = (await h.service.claim(spare))!;
    expect(run.runner_id).toBe(spare.id);
    await h.running(spare, run);
    ctx.repos.runners.update(pc.id, { status: 'online' });
    await h.finish(pc, run, { result: { summary: 'stale' } });
    expect(h.runsOf(c.id)[0]?.status).toBe('running');
    await h.finish(spare, run, {
      result: { summary: 'accepted', completed: true },
      usage: { cost_usd: 0 },
    });
    for (let i = 0; i < 100; i++) await h.finish(pc, run, { result: { summary: 'stale' } });
    expect(h.runsOf(c.id)).toMatchObject([
      { status: 'succeeded', result: { summary: 'accepted' } },
    ]);
    expect(await h.service.claim(pc)).toBeNull();
  },
);
