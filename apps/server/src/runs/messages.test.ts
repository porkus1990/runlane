/** Hints to a working agent: every one of them reaches exactly one follow-up run, or waits. */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openDatabase } from '@runlane/db';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createFakeExecutor } from '@runlane/runner-core';
import { buildApp } from '../app.ts';
import { hashPassword } from '../auth/password.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { deleteProject } from '../privacy/projects.ts';
import { startEmbeddedRunner } from '../runners/embedded.ts';
import { runnerHub } from '../runners/hub.ts';
import type { Run, Runner } from '@runlane/shared';
import { unresolved } from './external.ts';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import { runService } from './service.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.close();
});

async function working(patch: object = {}, executor = 'fake') {
  const host = h.host([executor]);
  const card = await h.card({ agent_config: { executor }, ...patch });
  const { run } = await h.claim(host, card.id);
  await h.running(host, run);
  return { host, card, run };
}

const send = (runId: string, text: string, mode: 'after' | 'now' = 'after', status = 201) =>
  h.api('POST', `/api/runs/${runId}/messages`, { text, mode }, status);
/** `now` as the owner, a project developer or a project token; returns the queued run. */
async function sendAs(as: 'owner' | 'developer' | 'token', runId: string, text: string) {
  if (as === 'owner') return (await send(runId, text, 'now')).run;
  const { repos } = h.app.ctx;
  const project = repos.projects.findBySlug('demo')!.id;
  let auth: { cookies: Record<string, string> } | { headers: { authorization: string } };
  if (as === 'token') {
    const secret = randomToken();
    repos.apiTokens.create({
      name: 'skript',
      project_id: project,
      hash: hashToken(secret),
      scopes: ['api:read', 'api:write'],
      expires_at: null,
    });
    auth = { headers: { authorization: `Bearer ${secret}` } };
  } else {
    const password = 'ein-langes-passwort';
    const user = repos.users.create({
      name: 'Entwicklung',
      email: 'dev@example.org',
      password_hash: await hashPassword(password),
      role: 'member',
    });
    repos.access.members.create({ user_id: user.id, project_id: project, role: 'developer' });
    const login = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: user.email, password },
    });
    auth = { cookies: Object.fromEntries(login.cookies.map((c) => [c.name, c.value])) };
  }
  const response = await h.app.inject({
    method: 'POST',
    url: `/api/runs/${runId}/messages`,
    payload: { text, mode: 'now' },
    ...auth,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json().run as { id: string } | null;
}
const list = (runId: string) => h.api('GET', `/api/runs/${runId}/messages`);
const states = async (runId: string) =>
  (await list(runId)).messages.map((m: { body: string; state: string; reason: string | null }) => [
    m.body,
    m.state,
    m.reason,
  ]);
const statuses = (cardId: string) => h.runsOf(cardId).map((r) => r.status);

describe('after the run', () => {
  test('three hints start one follow-up with all of them in order, in the same session', async () => {
    const { host, card, run } = await working();
    for (const text of ['Erstens', 'Zweitens', 'Drittens']) await send(run.id, text);
    expect(statuses(card.id)).toEqual(['running']);

    await h.finish(host, run);
    expect(statuses(card.id)).toEqual(['succeeded', 'queued']);
    const next = h.runsOf(card.id)[1]!;
    expect(next).toMatchObject({ parent_run_id: run.id, session_ref: 'sitzung' });
    expect(next.prompt).toMatch(/1\. Erstens[^]*2\. Zweitens[^]*3\. Drittens/);
    expect((await states(run.id)).map((s: unknown[]) => s[1])).toEqual(['used', 'used', 'used']);
    expect(h.columnOf(card.id)).not.toBe('Review');

    // A repeated report of the runner starts nothing more.
    await h.finish(host, run);
    expect(statuses(card.id)).toEqual(['succeeded', 'queued']);
  });

  test('a repeated submit is one hint', async () => {
    const { host, card, run } = await working();
    const first = await send(run.id, 'Nur einmal');
    const again = await send(run.id, 'Nur einmal');
    expect(again.message.id).toBe(first.message.id);
    await h.finish(host, run);
    expect((await send(run.id, 'Nur einmal')).run.id).toBe(h.runsOf(card.id)[1]!.id);
    expect(statuses(card.id)).toEqual(['succeeded', 'queued']);
    expect((await list(run.id)).messages).toHaveLength(1);
  });

  test('a hint that arrives just after the end starts the follow-up itself', async () => {
    const { host, card, run } = await working();
    await h.finish(host, run);
    expect(h.columnOf(card.id)).toBe('Review');

    const { run: next, message } = await send(run.id, 'Noch etwas');
    expect(message.state).toBe('used');
    expect(next.parent_run_id).toBe(run.id);
    // The next late one waits for the run that is already queued.
    expect((await send(run.id, 'Und noch etwas')).run).toBeNull();
    expect(statuses(card.id)).toEqual(['succeeded', 'queued']);
    const assigned = (await h.service.claim(host))!;
    await h.finish(host, assigned.run);
    expect(statuses(card.id)).toEqual(['succeeded', 'succeeded', 'queued']);
    expect(h.runsOf(card.id)[2]!.prompt).toContain('1. Und noch etwas');
  });

  test('a withdrawn hint starts nothing, a used one cannot be withdrawn', async () => {
    const { host, card, run } = await working();
    const { message } = await send(run.id, 'Doch nicht');
    await h.app.inject({
      method: 'DELETE',
      url: `/api/runs/${run.id}/messages/${message.id}`,
      cookies: h.cookies,
    });
    await h.finish(host, run);
    expect(statuses(card.id)).toEqual(['succeeded']);

    const used = await send(run.id, 'Jetzt aber');
    const refused = await h.app.inject({
      method: 'DELETE',
      url: `/api/runs/${run.id}/messages/${used.message.id}`,
      cookies: h.cookies,
    });
    expect(refused.json().error.code).toBe('runs.hint_used');
  });

  test('goes before the repair loop and before the automatic review', async () => {
    const { host, card, run } = await working(
      { agent_config: { executor: 'claude-code', review_after_success: 'same' } },
      'claude-code',
    );
    await send(run.id, 'Bitte kürzer');
    const result = {
      summary: 'Umgesetzt.',
      tests: { command: 'pnpm test', passed: false, output: 'rot' },
    };
    await h.finish(host, run, { result });
    expect(statuses(card.id)).toEqual(['succeeded', 'queued']);
    expect(h.runsOf(card.id)[1]!.prompt).toContain('Bitte kürzer');
    expect(h.events(card.id).filter((e) => e.payload.repair)).toEqual([]);
    expect(h.comments(card.id).join(' ')).not.toContain('Prüfauftrag');

    // Without hints the follow-up gets both as usual.
    const assigned = (await h.service.claim(host))!;
    await h.finish(host, assigned.run, { result: { summary: 'Grün.' } });
    expect(h.comments(card.id).join(' ')).toContain('Prüfauftrag');
  });

  test('a question in between: the answer takes the hint along', async () => {
    const { host, card, run } = await working();
    await send(run.id, 'Auf Deutsch');
    h.service.askUser(run.id, 'Welche Farbe?');
    await h.finish(host, run);
    expect(statuses(card.id)).toEqual(['needs_input']);
    await h.api('POST', `/api/runs/${run.id}/input`, { text: 'Blau' });
    expect(statuses(card.id)).toEqual(['succeeded', 'queued']);
    expect(h.runsOf(card.id)[1]!.prompt).toContain('Auf Deutsch');
    expect((await states(run.id))[0]![1]).toBe('used');
  });
});

describe('runs that do not succeed', () => {
  test('a cancelled run keeps its hints and starts nothing; going on takes them', async () => {
    const { card, run } = await working();
    await send(run.id, 'Später');
    await h.api('POST', `/api/runs/${run.id}/cancel`);
    expect(statuses(card.id)).toEqual(['cancelled']);
    expect(await states(run.id)).toEqual([['Später', 'pending', 'hint_run_cancelled']]);

    await h.api('POST', `/api/runs/${run.id}/retry`, undefined, 201);
    expect(h.runsOf(card.id)[1]!.prompt).toContain('Später');
    expect(await states(run.id)).toEqual([['Später', 'used', null]]);
  });

  test('a usage limit keeps them past the automatic retry until that run succeeded', async () => {
    const { host, card, run } = await working();
    await send(run.id, 'Danach');
    await h.finish(host, run, {
      status: 'failed',
      exit_reason: 'usage_limit',
      retry_at: new Date(Date.now() - 1000).toISOString(),
      result: null,
    });
    expect(statuses(card.id)).toEqual(['failed', 'queued']);
    expect(h.runsOf(card.id)[1]!.prompt).not.toContain('Danach');
    expect(await states(run.id)).toEqual([['Danach', 'pending', 'hint_usage_limit']]);

    const assigned = (await h.service.claim(host))!;
    await h.finish(host, assigned.run);
    expect(statuses(card.id)).toEqual(['failed', 'succeeded', 'queued']);
    expect(h.runsOf(card.id)[2]!.prompt).toContain('Danach');
  });

  test('a usage limit without a retry starts nothing', async () => {
    const { host, card, run } = await working();
    await send(run.id, 'Danach');
    await h.finish(host, run, { status: 'failed', exit_reason: 'usage_limit', result: null });
    expect(statuses(card.id)).toEqual(['failed']);
    expect((await send(run.id, 'Noch einer')).run).toBeNull();
    expect(statuses(card.id)).toEqual(['failed']);
    expect(await states(run.id)).toEqual([
      ['Danach', 'pending', 'hint_usage_limit'],
      ['Noch einer', 'pending', 'hint_usage_limit'],
    ]);
  });
});

describe('limits', () => {
  const runsPerDay = (n: number) =>
    h.api('PATCH', '/api/automation', { max_runs_per_card_per_day: n });

  test('the daily limit of the card keeps the hint with its reason', async () => {
    await runsPerDay(1);
    const { host, card, run } = await working();
    await send(run.id, 'Zu viel');
    await h.finish(host, run);
    expect(statuses(card.id)).toEqual(['succeeded']);
    expect(await states(run.id)).toEqual([['Zu viel', 'pending', 'runs.daily_limit']]);
    expect(h.comments(card.id).join(' ')).toContain('nicht gestartet');
    // The card goes on as after any successful run.
    expect(h.columnOf(card.id)).toBe('Review');
  });

  test('a follow-up counts for the daily limit', async () => {
    await runsPerDay(2);
    const { host, card, run } = await working();
    await send(run.id, 'Eins');
    await h.finish(host, run);
    const assigned = (await h.service.claim(host))!;
    await send(assigned.run.id, 'Zwei');
    await h.finish(host, assigned.run);
    expect(statuses(card.id)).toEqual(['succeeded', 'succeeded']);
    expect(await states(run.id)).toContainEqual(['Zwei', 'pending', 'runs.daily_limit']);
  });

  test('a spent daily budget keeps the hint and does not interrupt for it', async () => {
    const { card, run } = await working();
    await h.api('PATCH', '/api/automation', { daily_budget_usd: 0 });
    expect((await send(run.id, 'Stopp', 'now')).run).toBeNull();
    expect(statuses(card.id)).toEqual(['running']);
    expect(await states(run.id)).toEqual([['Stopp', 'pending', 'runs.budget_exhausted']]);
  });

  test('a refused interrupt leaves the run working', async () => {
    await runsPerDay(1);
    const { card, run } = await working();
    const cancel = vi.spyOn(runnerHub(h.app.ctx), 'cancel');
    expect((await send(run.id, 'Stopp', 'now')).run).toBeNull();
    expect(statuses(card.id)).toEqual(['running']);
    expect(cancel).not.toHaveBeenCalled();
    expect((await states(run.id))[0]![2]).toBe('runs.daily_limit');
  });

  test('only so many hints may wait on a card', async () => {
    const { run } = await working();
    for (let i = 0; i < 20; i++) await send(run.id, `Hinweis ${i}`);
    expect((await send(run.id, 'Einer zu viel', 'after', 409)).error.code).toBe(
      'runs.too_many_hints',
    );
    await send(run.id, 'x'.repeat(20_001), 'after', 400);
    await h.api('POST', `/api/runs/${run.id}/messages`, { text: 'x', mode: 'after', y: 1 }, 400);
  });
});

describe('now', () => {
  test('interrupts and queues exactly one continuation, earlier hints included', async () => {
    const { host, card, run } = await working();
    const cancel = vi.spyOn(runnerHub(h.app.ctx), 'cancel');
    await send(run.id, 'Vorher');
    const { run: next } = await send(run.id, 'Andere Richtung', 'now');
    expect(statuses(card.id)).toEqual(['cancelled', 'queued']);
    expect(next).toMatchObject({ parent_run_id: run.id });
    expect(h.runsOf(card.id)[0]!.exit_reason).toBe('interrupted');
    expect(h.runsOf(card.id)[1]!.prompt).toMatch(
      /mitten in der Arbeit unterbrochen[^]*1\. Vorher[^]*2\. Andere Richtung/,
    );
    expect(cancel).toHaveBeenCalledWith(run.id);

    // Double submit, and the runner still reporting success for the stopped run.
    expect((await send(run.id, 'Andere Richtung', 'now')).run.id).toBe(next.id);
    await h.finish(host, run);
    expect(statuses(card.id)).toEqual(['cancelled', 'queued']);
    const assigned = (await h.service.claim(host))!;
    expect(assigned.run.id).toBe(next.id);
    expect(assigned.run.session_ref).toBe('sitzung');
  });

  /** A real agent is interrupted while its runner is connected. */
  async function steerReal(as: 'owner' | 'developer' | 'token', prepare = (_run: Run) => {}) {
    const { host, card, run } = await working({}, 'claude-code');
    prepare(run);
    vi.spyOn(runnerHub(h.app.ctx), 'hasAssignedRun').mockReturnValue(true);
    const next = await sendAs(as, run.id, 'Anders');
    vi.restoreAllMocks();
    return { host, card, run, next };
  }
  const stopped = (
    host: Runner,
    run: Run,
    exit_reason = 'cancelled',
    status: 'cancelled' | 'failed' = 'cancelled',
  ) => h.finish(host, run, { status, exit_reason, result: null });
  const openMarkers = (cardId: string) => unresolved(h.events(cardId)).map((e) => e.payload.tool);
  const inbox = async (cardId: string) => {
    const data = await h.api('GET', '/api/workspace');
    return data.cards.find((c: { id: string }) => c.id === cardId);
  };

  test('the owner confirms with the click: one continuation, after the agent has ended', async () => {
    const { host, card, run, next } = await steerReal('owner');
    // Not before the runner has said that the agent is gone.
    expect(openMarkers(card.id)).toEqual(['runner.shell-or-git']);
    expect(await h.service.claim(host)).toBeNull();

    await stopped(host, run);
    expect(openMarkers(card.id)).toEqual([]);
    const resolved = h.events(card.id).find((e) => e.type === 'external_resolved')!;
    expect(resolved.payload).toMatchObject({
      run_id: run.id,
      performed: true,
      reason: 'beim Umsteuern bestätigt',
    });
    expect(resolved.actor).toMatch(/^user:/);
    const audit = h.app.ctx.repos.auditLog.list().filter((e) => e.action === 'external.resolved');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor).toBe(resolved.actor);

    expect((await h.service.claim(host))!.run.id).toBe(next!.id);
    await stopped(host, run);
    expect(statuses(card.id)).toEqual(['cancelled', 'claimed']);
  });

  test.each(['developer', 'token'] as const)(
    'for a %s the continuation waits for the owner, who finds it under "needs you"',
    async (as) => {
      const { host, card, run, next } = await steerReal(as);
      await stopped(host, run);
      expect(openMarkers(card.id)).toEqual(['runner.shell-or-git']);
      expect(await h.service.claim(host)).toBeNull();
      expect((await list(next!.id)).waiting_for_check).toBe(true);
      expect(await inbox(card.id)).toMatchObject({
        queueReason: 'external_check',
        attention_kind: 'start',
      });

      const [open] = unresolved(h.events(card.id));
      await h.api(
        'POST',
        `/api/cards/${card.id}/resolve-external`,
        { operation_id: open!.id, performed: false, reason: 'Nichts veröffentlicht.' },
        204,
      );
      expect((await h.service.claim(host))!.run.id).toBe(next!.id);
    },
  );

  test.each(['cancel_failed', 'stop_unconfirmed', 'run_not_found'])(
    'a runner that reports %s has confirmed nothing',
    async (reason) => {
      const { host, card, run } = await steerReal('owner');
      await stopped(host, run, reason, reason === 'cancel_failed' ? 'failed' : 'cancelled');
      expect(openMarkers(card.id)).toEqual(['runner.shell-or-git']);
      expect(await h.service.claim(host)).toBeNull();
    },
  );

  test('a runner that never confirms keeps the lock, and the owner is asked', async () => {
    const { host, card } = await steerReal('owner');
    expect(openMarkers(card.id)).toEqual(['runner.shell-or-git']);
    expect(await h.service.claim(host)).toBeNull();
    // No connected runner holds the run any more.
    expect(await inbox(card.id)).toMatchObject({ queueReason: 'external_check' });
  });

  const pluginCall = (cardId: string, runId: string) =>
    h.app.ctx.repos.cardEvents.create({
      card_id: cardId,
      actor: `agent:${runId}`,
      type: 'external_started',
      payload: { run_id: runId, tool: 'gmail.send', fingerprint: 'mail' },
    });

  test('an open plugin call is not covered: the run is not even interrupted', async () => {
    const { card, run, next } = await steerReal('owner', (run) => pluginCall(run.card_id, run.id));
    expect(next).toBeNull();
    expect(statuses(card.id)).toEqual(['running']);
    expect(openMarkers(card.id)).toEqual(['gmail.send']);
    expect((await states(run.id))[0]![2]).toBe('runs.external_unknown');
  });

  test('another open operation stays open and keeps the continuation waiting', async () => {
    const { host, card, run } = await steerReal('owner');
    pluginCall(card.id, run.id);
    await stopped(host, run);
    expect(openMarkers(card.id)).toEqual(['gmail.send']);
    expect(await h.service.claim(host)).toBeNull();
  });

  test('before the agent works there is nothing to interrupt', async () => {
    const card = await h.card();
    const run = h.service.enqueue(card.id, { actor: 'system' });
    expect((await send(run.id, 'Schon mal', 'now')).run).toBeNull();
    expect(statuses(card.id)).toEqual(['queued']);
  });
});

test('waiting hints and the queued continuation survive a restart of the server', async () => {
  // Restart for real: the same database file, a new server process state.
  const file = join(h.box.root, 'restart.sqlite');
  h.defaults({ max_parallel_runs: 3 });
  const first = await working();
  await send(first.run.id, 'Wartet');
  const second = await working({}, 'fake');
  await send(second.run.id, 'Umsteuern', 'now');
  const third = await working({}, 'claude-code');
  vi.spyOn(runnerHub(h.app.ctx), 'hasAssignedRun').mockReturnValue(true);
  await send(third.run.id, 'Auch umsteuern', 'now');
  vi.restoreAllMocks();
  await h.app.ctx.db.$client.backup(file);

  const app = await buildApp({ config: h.app.ctx.config, db: openDatabase(file) });
  await app.ready();
  try {
    const service = runService(app.ctx);
    const bodies = app.ctx.repos.runMessages.pendingByCard(first.card.id).map((m) => m.body);
    expect(bodies).toEqual(['Wartet']);
    const runsOf = (id: string) => app.ctx.repos.runs.listByCard(id).map((r) => r.status);
    expect(runsOf(second.card.id)).toEqual(['cancelled', 'queued']);
    await service.finished(first.host.id, {
      type: 'finished',
      run_id: first.run.id,
      epoch: first.run.epoch,
      status: 'succeeded',
      exit_reason: null,
      result: { summary: 'Fertig.' },
      usage: null,
      session_ref: 'sitzung',
    });
    expect(runsOf(first.card.id)).toEqual(['succeeded', 'queued']);

    const open = () => unresolved(app.ctx.repos.cardEvents.listByCard(third.card.id));
    expect(open()).toHaveLength(1);
    await service.finished(third.host.id, {
      type: 'finished',
      run_id: third.run.id,
      epoch: third.run.epoch,
      status: 'cancelled',
      exit_reason: 'cancelled',
      result: null,
      usage: null,
      session_ref: 'sitzung',
    });
    expect(open()).toEqual([]);
  } finally {
    await app.close();
    app.ctx.db.$client.close();
  }
});

test('viewers are refused and members of another project reach nothing', async () => {
  h.defaults({ max_parallel_runs: 3 });
  const { run } = await working();
  const { message } = await send(run.id, 'Intern');
  const { repos } = h.app.ctx;
  const foreign = await h.api('POST', '/api/projects', { slug: 'fremd', name: 'Fremd' });
  const member = async (email: string, project: string, role: 'viewer' | 'developer') => {
    const user = repos.users.create({
      name: email,
      email,
      password_hash: await hashPassword('ein-langes-passwort'),
      role: 'member',
    });
    repos.access.members.create({ user_id: user.id, project_id: project, role });
    const login = await h.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email, password: 'ein-langes-passwort' },
    });
    expect(login.statusCode).toBe(200);
    return Object.fromEntries(login.cookies.map((c) => [c.name, c.value]));
  };
  const demo = repos.projects.findBySlug('demo')!.id;
  const viewer = await member('v@example.org', demo, 'viewer');
  const outsider = await member('o@example.org', foreign.project.id, 'developer');
  const developer = await member('d@example.org', demo, 'developer');
  const call = (
    cookies: Record<string, string>,
    method: 'GET' | 'POST' | 'DELETE',
    path = '',
    payload?: object,
  ) =>
    h.app
      .inject({
        method,
        url: `/api/runs/${run.id}/messages${path}`,
        cookies,
        ...(payload ? { payload } : {}),
      })
      .then((r) => r.statusCode);
  const hint = { text: 'Von mir', mode: 'after' };

  expect(await call(viewer, 'GET')).toBe(200);
  expect(await call(viewer, 'POST', '', hint)).toBe(403);
  expect(await call(viewer, 'DELETE', `/${message.id}`)).toBe(403);
  expect(await call(outsider, 'GET')).toBe(403);
  expect(await call(outsider, 'POST', '', hint)).toBe(403);
  expect(await call(outsider, 'DELETE', `/${message.id}`)).toBe(403);
  expect(await call(developer, 'POST', '', { ...hint, mode: 'now' })).toBe(201);

  // A hint cannot be withdrawn through a run of another card.
  const waiting = await send((await working()).run.id, 'Fremde Karte');
  const other = await working();
  const crossed = await h.app.inject({
    method: 'DELETE',
    url: `/api/runs/${other.run.id}/messages/${waiting.message.id}`,
    cookies: h.cookies,
  });
  expect(crossed.statusCode).toBe(404);
});

test('hints go with their run, card and project and are part of the member data', async () => {
  const { card, run } = await working();
  await send(run.id, 'Weg damit');
  const count = () =>
    (h.app.ctx.db.$client.prepare('SELECT count(*) AS n FROM run_messages').get() as { n: number })
      .n;
  h.app.ctx.repos.runs.delete(run.id);
  expect(count()).toBe(0);

  const again = await working();
  await send(again.run.id, 'Weg damit');
  h.app.ctx.repos.cards.delete(again.card.id);
  expect(count()).toBe(0);

  const last = await working();
  await send(last.run.id, 'Weg damit');
  const owner = h.app.ctx.repos.users.list()[0]!;
  const data = await h.api('GET', `/api/team/${owner.id}/export`);
  expect(JSON.stringify(data.run_hints)).toContain('Weg damit');
  const project = h.app.ctx.repos.projects.findBySlug('demo')!;
  await deleteProject(h.app.ctx, project, 'system');
  expect(count()).toBe(0);
  expect(card.id).toBeTruthy();
});

test('a shutdown repeats the run without the hints; they follow once it succeeded', async () => {
  const { host, card, run } = await working();
  await send(run.id, 'Nach dem Neustart');
  expect(h.service.interruptForShutdown([host.id])).toBe(1);
  expect(statuses(card.id)).toEqual(['cancelled', 'queued']);
  expect(h.runsOf(card.id)[1]!.prompt).not.toContain('Nach dem Neustart');

  await h.finish(host, run, { status: 'cancelled', result: null });
  const assigned = (await h.service.claim(host))!;
  await h.finish(host, assigned.run);
  expect(statuses(card.id)).toEqual(['cancelled', 'succeeded', 'queued']);
  expect(h.runsOf(card.id)[2]!.prompt).toContain('Nach dem Neustart');
});

test('on a real runner the continuation finds the branch and the unfinished changes', async () => {
  const slow = createFakeExecutor({
    steps: [{ write: 'halb.txt', content: 'angefangen\n' }, { sleep_ms: 60_000 }],
  });
  let found = '';
  const agent = await startEmbeddedRunner(h.app, {
    executors: [
      {
        ...slow,
        async start(ctx) {
          if (!ctx.prompt.includes('unterbrochen')) return slow.start(ctx);
          found = await readFile(join(ctx.workdir, 'halb.txt'), 'utf8');
          return createFakeExecutor({ steps: [] }).start(ctx);
        },
      },
    ],
    limits: { max_parallel: 2, resources: {} },
    log: () => {},
    heartbeatMs: 30,
  });
  try {
    const card = await h.card();
    const run = h.service.enqueue(card.id, { actor: 'system' });
    await vi.waitFor(
      () => expect(existsSync(join(h.service.get(run.id).workdir ?? '/x', 'halb.txt'))).toBe(true),
      { timeout: 15_000 },
    );
    await send(run.id, 'Kürzer bitte', 'now');
    await vi.waitFor(() => expect(statuses(card.id)).toEqual(['cancelled', 'succeeded']), {
      timeout: 15_000,
    });
    expect(found).toBe('angefangen\n');
    const [first, second] = h.runsOf(card.id);
    expect(second!.branch).toBe(first!.branch);
    expect(second!.session_ref).toBe('fake-session');
  } finally {
    await agent.stop();
  }
});

test('a real runner confirms the end, so the owner’s redirect goes on by itself', async () => {
  // The fake agent under a real executor's name: the interrupt leaves the external marker.
  const script = createFakeExecutor({ steps: [{ sleep_ms: 60_000 }] });
  const agent = await startEmbeddedRunner(h.app, {
    executors: [
      {
        ...script,
        id: 'claude-code',
        start: (ctx) =>
          ctx.prompt.includes('unterbrochen')
            ? createFakeExecutor({ steps: [] }).start(ctx)
            : script.start(ctx),
      },
    ],
    limits: { max_parallel: 2, resources: {} },
    log: () => {},
    heartbeatMs: 30,
  });
  try {
    const card = await h.card({ agent_config: { executor: 'claude-code' } });
    const run = h.service.enqueue(card.id, { actor: 'system' });
    await vi.waitFor(() => expect(statuses(card.id)).toEqual(['running']), { timeout: 15_000 });
    await send(run.id, 'Anders weiter', 'now');
    await vi.waitFor(() => expect(statuses(card.id)).toEqual(['cancelled', 'succeeded']), {
      timeout: 15_000,
    });
    expect(unresolved(h.events(card.id))).toEqual([]);
  } finally {
    await agent.stop();
  }
});
