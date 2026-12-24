/** Move a card, a run happens: server, run service, embedded runner and fake executor together. */
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createFakeExecutor, type FakeScript, type RunnerAgent } from '@runlane/runner-core';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import type { Card, Column, Run } from '@runlane/shared';
import { hashToken, randomToken } from './auth/tokens.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { resolveExternal, unresolved, reserveExternal } from './runs/external.ts';
import { runnerHub } from './runners/hub.ts';
import { LEASE_MS, runService } from './runs/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
let agent: RunnerAgent | null;
let columns: Column[];

beforeEach(async () => {
  box = createSandbox();
  agent = null;
  app = await createTestApp({ RUNLANE_DATA: join(box.root, 'server') });
  await app.ready();
  cookies = await loginOwner(app);
  const created = await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  columns = created.columns;
  await api('POST', '/api/projects/demo/repos', {
    provider: 'local',
    name: 'demo',
    local_path: box.remote,
  });
});

afterEach(async () => {
  await agent?.stop();
  await app.close();
  box.remove();
});

async function api(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, status = 0) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  if (status) expect(response.statusCode, response.body).toBe(status);
  else expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

const runner = async () =>
  (agent = await startEmbeddedRunner(app, {
    executors: [createFakeExecutor()],
    log: () => {},
    heartbeatMs: 30,
    cancelGraceMs: 500,
  }));

const column = (name: string) => columns.find((c) => c.name === name)!.id;

async function card(script: FakeScript, patch: object = {}): Promise<Card> {
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: column('Bereit'),
    title: 'Aufgabe',
    body: `Tu was.\n\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    agent_config: { executor: 'fake' },
    ...patch,
  });
  return card;
}

const move = (id: string, name: string) =>
  api('POST', `/api/cards/${id}/move`, { column_id: column(name) });
const detail = (id: string) => api('GET', `/api/cards/${id}`);
const columnOf = async (id: string) =>
  columns.find((c) => c.id === app.ctx.repos.cards.get(id)!.column_id)!.name;
const runsOf = (id: string) => app.ctx.repos.runs.listByCard(id);
const comments = (id: string) => app.ctx.repos.cardComments.listByCard(id).map((c) => c.body);

const until = (check: () => unknown) =>
  expect.poll(check, { timeout: 10_000, interval: 20 }).toBeTruthy();
const statusIs = (id: string, status: Run['status'], attempt = 1) =>
  until(() => runsOf(id)[attempt - 1]?.status === status);

describe('from the card to the run', () => {
  test('succeeds: events, result, costs and the card moves to review', async () => {
    await runner();
    const c = await card({
      steps: [{ message: 'Los.' }, { event: { type: 'usage', payload: { cost_usd: 0.5 } } }],
      outcome: { result: { summary: 'Erledigt.' }, usage: { cost_usd: 0.7 } },
    });
    await move(c.id, 'Umsetzung');
    await statusIs(c.id, 'succeeded');

    const [run] = runsOf(c.id);
    expect(run).toMatchObject({ usage: { cost_usd: 0.7 }, session_ref: 'fake-session' });
    expect(run!.prompt).toContain('DEMO-1');
    expect(run!.branch).toContain('demo-1');
    expect(app.ctx.repos.cards.get(c.id)!.branch).toBe(run!.branch);
    expect(await columnOf(c.id)).toBe('Review');
    expect(comments(c.id)).toContain('Erledigt.');
    expect(app.ctx.repos.jobs.listByType('run')).toEqual([]);
    const moved = (await detail(c.id)).events.filter((e: { type: string }) => e.type === 'moved');
    expect(
      moved.map((e: { payload: { to_column_name: string } }) => e.payload.to_column_name),
    ).toEqual(['Umsetzung', 'Review']);

    const { events } = await api('GET', `/api/runs/${run!.id}/events`);
    const statuses = events
      .filter((e: { type: string }) => e.type === 'status')
      .map((e: { payload: { status: string } }) => e.payload.status);
    expect(statuses).toEqual(['preparing', 'running', 'succeeded']);
    const { runs } = await api('GET', '/api/runs?status=succeeded');
    expect(runs).toMatchObject([{ id: run!.id, card: { ref: 'DEMO-1' } }]);
    expect(runs[0]).not.toHaveProperty('prompt');
    expect((await api('GET', '/api/runs?q=los.')).runs).toHaveLength(1);
    expect((await api('GET', '/api/runs?q=nothingfound')).runs).toHaveLength(0);
    expect((await api('GET', '/api/automation')).spent_today_usd).toBeCloseTo(0.7);
  });

  test('a research card without pull request is done', async () => {
    await runner();
    const c = await card(
      { outcome: { result: { summary: 'Fertig.', completed: true } } },
      { kind: 'research' },
    );
    await move(c.id, 'Umsetzung');
    await statusIs(c.id, 'succeeded');
    expect(await columnOf(c.id)).toBe('Erledigt');
  });

  test('fails: blocked with a comment, then retried by hand', async () => {
    await runner();
    const c = await card({ outcome: { status: 'failed', exit_reason: 'kaputt', result: null } });
    await move(c.id, 'Umsetzung');
    await statusIs(c.id, 'failed');
    // The standard board has no column with role `blocked`: the card stays.
    expect(await columnOf(c.id)).toBe('Umsetzung');
    expect(comments(c.id)).toContain('Lauf 1 ist fehlgeschlagen: kaputt');

    const [first] = runsOf(c.id);
    const { run } = await api('POST', `/api/runs/${first!.id}/retry`, {}, 201);
    expect(run).toMatchObject({ attempt: 2, parent_run_id: first!.id, session_ref: null });
    await statusIs(c.id, 'failed', 2);
  });

  test('a failed run moves the card to a blocked column', async () => {
    const { column: blocked } = await api('POST', '/api/projects/demo/columns', {
      name: 'Blockiert',
      role: 'blocked',
    });
    columns.push(blocked);
    await runner();
    const c = await card({ outcome: { status: 'failed', result: null } });
    await move(c.id, 'Umsetzung');
    await statusIs(c.id, 'failed');
    expect(await columnOf(c.id)).toBe('Blockiert');
  });

  test('question and answer, then rework on the same session', async () => {
    await runner();
    const c = await card({ steps: [{ ask: 'Welche Farbe?' }] });
    await move(c.id, 'Umsetzung');
    await statusIs(c.id, 'needs_input');
    expect(await columnOf(c.id)).toBe('Wartet auf dich');
    expect(comments(c.id)).toContain('Welche Farbe?');

    const [run] = runsOf(c.id);
    await api('POST', `/api/runs/${run!.id}/input`, { text: 'Blau' });
    await statusIs(c.id, 'succeeded');
    expect(JSON.stringify(runService(app.ctx).events(run!.id))).toContain('Antwort: Blau');
    await api('POST', `/api/runs/${run!.id}/input`, { text: 'x' }, 409);

    const reworked = await api('POST', `/api/runs/${run!.id}/rework`, { feedback: 'Grün!' }, 201);
    expect(reworked.run).toMatchObject({ attempt: 2, session_ref: 'fake-session' });
    await statusIs(c.id, 'needs_input', 2);
    expect(runsOf(c.id)[1]!.prompt).toContain('Grün!');
    expect(runsOf(c.id)[1]!.branch).toBe(run && runsOf(c.id)[0]!.branch);
  });

  test('immediate rework waits for the interrupted worktree and resumes its session', async () => {
    let release!: () => void;
    const stopped = new Promise<void>((resolve) => (release = resolve));
    const fake = createFakeExecutor({ steps: [{ sleep_ms: 60_000 }] });
    const followup = createFakeExecutor({ steps: [{ message: 'Fortgesetzt.' }] });
    agent = await startEmbeddedRunner(app, {
      executors: [
        {
          ...fake,
          async start(ctx) {
            if (ctx.resumeSessionRef) return followup.start(ctx);
            const handle = await fake.start(ctx);
            return {
              ...handle,
              async wait() {
                const result = await handle.wait();
                await stopped;
                return result;
              },
            };
          },
        },
      ],
      limits: { max_parallel: 2, resources: {} },
      log: () => {},
      heartbeatMs: 30,
    });
    try {
      const c = await card({});
      await move(c.id, 'Umsetzung');
      await statusIs(c.id, 'running');
      const [first] = runsOf(c.id);
      const result = await api('POST', '/api/runs/' + first!.id + '/interrupt', {});
      expect(result.run.exit_reason).toBe('interrupted');
      expect(await columnOf(c.id)).toBe('Wartet auf dich');
      await api(
        'POST',
        '/api/runs/' + first!.id + '/rework',
        { feedback: 'Anders fortfahren' },
        201,
      );
      const second = runsOf(c.id)[1]!;
      expect(second).toMatchObject({ status: 'queued', session_ref: null });
      expect(await runService(app.ctx).claim(app.ctx.repos.runners.list()[0]!)).toBeNull();

      release();
      await statusIs(c.id, 'succeeded', 2);
      expect(runsOf(c.id)[1]).toMatchObject({
        branch: runsOf(c.id)[0]!.branch,
        session_ref: 'fake-session',
        parent_run_id: first!.id,
      });
      expect(comments(c.id)).toContain('Fertig.');
    } finally {
      release();
    }
  });
  test('review rule creates only a single research follow-up', async () => {
    await runner();
    const c = await card(
      { steps: [], outcome: { result: { summary: 'Getestet' } } },
      { agent_config: { executor: 'fake', review_after_success: 'same' } },
    );
    await move(c.id, 'Umsetzung');
    await statusIs(c.id, 'succeeded');
    const review = app.ctx.repos.cards.search({}).find((x) => x.kind === 'research')!;
    expect(review.agent_config.review_after_success).toBeUndefined();
    expect(runsOf(review.id)[0]!.prompt).toContain('Prüfbericht');
  });
  test('unsuccessful code and successful research do not schedule automatic review', async () => {
    await runner();
    const config = { executor: 'fake', review_after_success: 'same' };
    const failed = await card(
      { outcome: { status: 'failed', result: null } },
      { agent_config: config },
    );
    const research = await card(
      { outcome: { result: { completed: true, summary: 'Fertig' } } },
      { kind: 'research', agent_config: config },
    );
    await move(failed.id, 'Umsetzung');
    await statusIs(failed.id, 'failed');
    await move(research.id, 'Umsetzung');
    await statusIs(research.id, 'succeeded');
    expect(
      app.ctx.repos.cards
        .search({})
        .map(({ id }) => id)
        .sort(),
    ).toEqual([failed.id, research.id].sort());
    expect(app.ctx.repos.runs.list()).toHaveLength(2);
    expect(app.ctx.repos.jobs.listByType('run')).toEqual([]);
  });

  test('cancel', async () => {
    await runner();
    const c = await card({ steps: [{ sleep_ms: 60_000 }] });
    await move(c.id, 'Umsetzung');
    await statusIs(c.id, 'running');
    const [run] = runsOf(c.id);
    await api('POST', `/api/runs/${run!.id}/cancel`, {});
    expect(runsOf(c.id)[0]).toMatchObject({ status: 'cancelled', exit_reason: 'cancelled' });
    await until(() => agent!.activeRuns === 0);
    expect(runsOf(c.id)[0]!.status).toBe('cancelled');
    await api('POST', `/api/runs/${run!.id}/cancel`, {}, 409);
  });
});

describe('column triggers', () => {
  test('an incomplete card stays with a note', async () => {
    const c = await card({}, { body: '' });
    await move(c.id, 'Umsetzung');
    await until(() => comments(c.id).length > 0);
    expect(comments(c.id)).toEqual(['Unvollständig: Es fehlt Text.']);
    expect(runsOf(c.id)).toEqual([]);
    const error = await api('POST', `/api/cards/${c.id}/runs`, {}, 409);
    expect(error.error.code).toBe('runs.not_ready');
  });

  test('waits for dependencies and starts once they are done', async () => {
    await runner();
    const first = await card({});
    const second = await card({}, { depends_on: [first.id] });
    await move(second.id, 'Umsetzung');
    await until(() => comments(second.id).includes('Wartet auf DEMO-1.'));
    expect(runsOf(second.id)).toEqual([]);
    expect(await api('GET', `/api/cards/${second.id}/runs`)).toMatchObject({
      waiting_for: ['DEMO-1'],
    });
    await move(first.id, 'Erledigt');
    await statusIs(second.id, 'succeeded');
  });

  test('pulling a card back withdraws the queued run', async () => {
    const c = await card({});
    await move(c.id, 'Umsetzung');
    await statusIs(c.id, 'queued');
    await move(c.id, 'Bereit');
    await statusIs(c.id, 'cancelled');
    expect(app.ctx.repos.jobs.listByType('run')).toEqual([]);
  });

  test('the trigger survives as a job', async () => {
    const c = await card({});
    app.ctx.repos.jobs.create({
      type: 'card.entered',
      run_at: new Date().toISOString(),
      payload: { card_id: c.id, column_id: c.column_id, actor: 'system' },
    });
    app.ctx.repos.columns.update(c.column_id, { trigger: { on_enter: 'start_run' } });
    // Any card entering a column processes what is due.
    await card({});
    await until(() => runsOf(c.id).length === 1);
  });
});

describe('limits', () => {
  test('runs per card and day', async () => {
    await api('PATCH', '/api/automation', { max_runs_per_card_per_day: 1 });
    const c = await card({});
    await api('POST', `/api/cards/${c.id}/runs`, {}, 201);
    const busy = await api('POST', `/api/cards/${c.id}/runs`, {}, 409);
    expect(busy.error.code).toBe('runs.active');
    await api('POST', `/api/runs/${runsOf(c.id)[0]!.id}/cancel`, {});
    const limit = await api('POST', `/api/cards/${c.id}/runs`, {}, 409);
    expect(limit.error.code).toBe('runs.daily_limit');
  });

  test('pause and budget hold queued runs, one run per project at a time', async () => {
    await runner();
    await api('PATCH', '/api/automation', { paused: true });
    const first = await card({ steps: [{ ask: '?' }] });
    const second = await card({});
    await move(first.id, 'Umsetzung');
    await move(second.id, 'Umsetzung');
    await statusIs(second.id, 'queued');
    expect(runsOf(first.id)[0]!.status).toBe('queued');

    await api('PATCH', '/api/automation', { paused: false, daily_budget_usd: 0 });
    expect(await api('GET', '/api/automation')).toMatchObject({ budget_exhausted: true });
    expect(runsOf(first.id)[0]!.status).toBe('queued');

    await api('PATCH', '/api/automation', { daily_budget_usd: null });
    await statusIs(first.id, 'needs_input');
    expect(runsOf(second.id)[0]!.status).toBe('queued');
    await api('POST', `/api/runs/${runsOf(first.id)[0]!.id}/input`, { text: 'ok' });
    await statusIs(second.id, 'succeeded');
  });

  test('a global slot and pause hold a second project without stopping the first run', async () => {
    agent = await startEmbeddedRunner(app, {
      executors: [createFakeExecutor()],
      limits: { max_parallel: 2, resources: {} },
      log: () => {},
      heartbeatMs: 30,
    });
    await api('PATCH', '/api/automation', { max_parallel: 1 });
    const first = await card({ steps: [{ ask: 'Weiter?' }] });
    await move(first.id, 'Umsetzung');
    await statusIs(first.id, 'needs_input');
    const { columns: otherColumns } = await api('POST', '/api/projects', {
      slug: 'other',
      name: 'Other',
    });
    await api('POST', '/api/projects/other/repos', {
      provider: 'local',
      name: 'other',
      local_path: box.remote,
    });
    const { card: second } = await api('POST', '/api/projects/other/cards', {
      column_id: (otherColumns as Column[]).find((column) => column.role === 'todo')!.id,
      title: 'Aufgabe',
      body: 'Tu was.',
      agent_config: { executor: 'fake' },
    });
    await api('POST', `/api/cards/${second.id}/runs`, {}, 201);
    await statusIs(second.id, 'queued');
    await api('PATCH', '/api/automation', { paused: true });
    expect(runsOf(first.id)[0]!.status).toBe('needs_input');
    await api('POST', `/api/runs/${runsOf(first.id)[0]!.id}/input`, { text: 'Ja' });
    await statusIs(first.id, 'succeeded');
    expect(runsOf(second.id).map((run) => run.status)).toEqual(['queued']);
    expect(app.ctx.repos.jobs.listByType('run')).toHaveLength(1);
    await api('PATCH', '/api/automation', { paused: false });
    await statusIs(second.id, 'succeeded');
    expect([runsOf(first.id).length, runsOf(second.id).length]).toEqual([1, 1]);
    expect(app.ctx.repos.jobs.listByType('run')).toEqual([]);
  });
});

describe('lost runners', () => {
  const fakeHost = (executors = ['fake']) => {
    const { apiTokens, projects, runners } = app.ctx.repos;
    const token = apiTokens.create({
      name: 'Test Linux',
      project_id: projects.findBySlug('demo')!.id,
      hash: hashToken(randomToken()),
      scopes: ['runner'],
      expires_at: null,
    });
    return runners.create({
      name: 'weg',
      kind: 'remote',
      token_id: token.id,
      capabilities: { executors, os: 'linux', tools: [], labels: [] },
      limits: { max_parallel: 1, resources: {} },
    });
  };

  test('a revoked runner cannot claim work and is excluded from capacity', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await card({});
    const run = service.enqueue(c.id, { actor: 'system' });
    app.ctx.repos.apiTokens.delete(host.token_id!);
    const revoked = app.ctx.repos.runners.get(host.id)!;
    expect(revoked.token_id).toBeNull();
    expect(await service.claim(host)).toBeNull();
    expect(await service.claim(revoked)).toBeNull();
    const row = (await api('GET', '/api/workspace')).cards.find((item: Card) => item.id === c.id);
    expect(row.queueReason).toBe('offline');
    expect(service.get(run.id).status).toBe('queued');
  });

  test('an interrupted real executor needs reconciliation even after its stop receipt', async () => {
    const service = runService(app.ctx);
    const host = fakeHost(['claude-code']);
    const c = await card({}, { agent_config: { executor: 'claude-code' } });
    const run = service.enqueue(c.id, { actor: 'system' });
    expect(await service.claim(host)).not.toBeNull();
    await service.event(host.id, {
      type: 'event',
      run_id: run.id,
      seq: 1,
      event: { type: 'status', payload: { status: 'running' } },
    });
    service.interrupt(run.id, 'system');
    await service.runnerLost(host.id);
    expect(() => service.retry(run.id, 'system')).toThrow();
    await service.finished(host.id, {
      type: 'finished',
      run_id: run.id,
      status: 'cancelled',
      exit_reason: 'run_not_found',
      result: null,
      usage: null,
      session_ref: null,
    });
    expect(() => service.retry(run.id, 'system')).toThrow();
    await service.finished(host.id, {
      type: 'finished',
      run_id: run.id,
      status: 'cancelled',
      exit_reason: 'cancelled',
      result: null,
      usage: null,
      session_ref: 'test-session',
    });
    expect(() => service.rework(run.id, 'Weiter', 'system')).toThrow();
    const [operation] = unresolved(app.ctx.repos.cardEvents.listByCard(c.id));
    resolveExternal(
      app.ctx,
      c.id,
      operation!.id,
      false,
      'Fixture recorded no side effect',
      'system',
    );
    const followup = service.rework(run.id, 'Weiter', 'system');
    expect(followup.session_ref).toBe('test-session');
    expect(await service.claim(host)).toMatchObject({ run: { id: followup.id } });
  });

  test('failed command receipts retain the reason and require checking external effects', async () => {
    const service = runService(app.ctx);
    const host = fakeHost(['claude-code']);
    const c = await card({}, { agent_config: { executor: 'claude-code' } });
    const run = service.enqueue(c.id, { actor: 'system' });
    expect(await service.claim(host)).not.toBeNull();
    const receipt = {
      type: 'finished',
      run_id: run.id,
      status: 'failed',
      exit_reason: 'executor_error',
      result: null,
      usage: null,
      session_ref: null,
    } as const;
    await service.finished(host.id, receipt);
    await service.finished(host.id, receipt);
    expect(service.get(run.id).exit_reason).toBe('executor_error');
    const pending = unresolved(app.ctx.repos.cardEvents.listByCard(c.id));
    expect(pending).toHaveLength(1);
    expect(() => service.retry(run.id, 'system')).toThrow();
    resolveExternal(
      app.ctx,
      c.id,
      pending[0]!.id,
      false,
      'Fixture recorded no side effect',
      'system',
    );
    expect(service.retry(run.id, 'system').parent_run_id).toBe(run.id);
  });

  test('the workspace explains blocked claims and clears the reason at handoff', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await card({});
    service.enqueue(c.id, { actor: 'system' });
    const row = async () =>
      (await api('GET', '/api/workspace')).cards.find((x: Card) => x.id === c.id);
    app.ctx.repos.runners.update(host.id, { status: 'offline' });
    expect((await row()).queueReason).toBe('offline');
    app.ctx.repos.runners.update(host.id, { status: 'busy' });
    expect((await row()).queueReason).toBe('runner_busy');
    await api('PATCH', '/api/automation', { daily_budget_usd: 0 });
    expect((await row()).queueReason).toBe('budget');
    await api('PATCH', '/api/automation', { paused: true });
    expect((await row()).queueReason).toBe('paused');
    expect(await service.claim(host)).toBeNull();
    await api('PATCH', '/api/automation', { paused: false, daily_budget_usd: null });
    app.ctx.repos.runners.update(host.id, { status: 'online' });
    expect(await service.claim(host)).not.toBeNull();
    const claimed = await row();
    expect(claimed.status).toBe('claimed');
    expect(claimed).not.toHaveProperty('queueReason');
  });
  test('manual start and move agree after reload, duplicate starts only queue one job', async () => {
    const c = await card({}, { body: '' });
    const path = '/api/cards/' + c.id + '/runs';
    const row = async () =>
      (await api('GET', '/api/workspace')).cards.find((x: Card) => x.id === c.id);
    await api('POST', path, {}, 409);
    expect(await row()).toMatchObject({ blocked: true, missingBody: true });
    await move(c.id, 'Umsetzung');
    expect(await row()).toMatchObject({ blocked: true, missingBody: true });
    await api('PATCH', '/api/cards/' + c.id, { body: 'Test' });
    const replies = await Promise.all(
      [0, 1].map(() => app.inject({ method: 'POST', url: path, cookies, payload: {} })),
    );
    expect(replies.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(runsOf(c.id)).toHaveLength(1);
    expect((await row()).blocked).toBe(false);
  });

  test('a lost external acknowledgement blocks replay until the owner reconciles it', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await card({});
    service.enqueue(c.id, { actor: 'system' });
    const { run } = (await service.claim(host))!;
    const confirm = reserveExternal(app.ctx, run.id, 'calendar.send', 'unittest');
    expect(() => reserveExternal(app.ctx, run.id, 'calendar.send', 'unittest')).toThrow();
    await service.runnerLost(host.id);
    expect(runsOf(c.id).map((r) => r.exit_reason)).toEqual(['external_unknown']);
    expect(() => service.retry(run.id, 'system')).toThrow();
    const item = await api('GET', '/api/cards/' + c.id);
    const operation_id = item.external_pending[0].id;
    const payload = { operation_id, performed: true, reason: 'Calendar confirmed the invitation' };
    const url = '/api/cards/' + c.id + '/resolve-external';
    expect((await app.inject({ method: 'POST', url, cookies, payload })).statusCode).toBe(204);
    expect((await app.inject({ method: 'POST', url, cookies, payload })).statusCode).toBe(409);
    expect(
      app.ctx.repos.auditLog.list().find((row) => row.action === 'external.resolved')?.details,
    ).toMatchObject({ operation_id, reason: payload.reason });
    confirm();
    expect(runsOf(c.id)).toHaveLength(1);
    const follow = service.retry(run.id, 'system');
    expect(() => reserveExternal(app.ctx, follow.id, 'calendar.send', 'unittest')).toThrow();
  });

  test('a confirmed external action suppresses automatic requeue after runner loss', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await card({});
    service.enqueue(c.id, { actor: 'system' });
    const { run } = (await service.claim(host))!;
    reserveExternal(app.ctx, run.id, 'calendar.send', 'unittest')();
    await service.runnerLost(host.id);
    expect(runsOf(c.id).map((r) => r.status)).toEqual(['failed']);
    expect((await api('GET', '/api/cards/' + c.id)).external_pending).toEqual([]);
  });
  test('a lost connection ends the run only after the grace and queues it again', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await card({});
    service.enqueue(c.id, { actor: 'system' });
    await service.claim(host);
    service.sweep(Date.now() + 1000);
    expect(runsOf(c.id)[0]!.status).toBe('claimed');
    service.sweep(Date.now() + LEASE_MS + 1000);
    expect(runsOf(c.id).map((r) => r.status)).toEqual(['claimed']);
    service.sweep(Date.now() + 30 * 60_000 + 1000);
    expect(runsOf(c.id).map((r) => [r.status, r.exit_reason])).toEqual([
      ['failed', 'runner_lost'],
      ['queued', null],
    ]);
    // The retry waits for its backoff (HL-7); it is claimed once that time has passed.
    expect(await service.claim(host)).toBeNull();
    app.ctx.repos.runs.update(runsOf(c.id)[1]!.id, { not_before: '2000-01-01T00:00:00.000Z' });
    await service.claim(host);
    await service.runnerLost(host.id);
    expect(runsOf(c.id).map((r) => r.status)).toEqual(['failed', 'failed', 'queued']);
    expect(runnerHub(app.ctx).isConnected(host.id)).toBe(false);
  });

  test('cancelling during preparation ignores a late finish after the follow-up starts', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await card({});
    service.enqueue(c.id, { actor: 'system' });
    const { run } = (await service.claim(host))!;
    await service.event(host.id, {
      type: 'event',
      run_id: run.id,
      seq: 0,
      event: { type: 'status', payload: { status: 'preparing' } },
    });
    await statusIs(c.id, 'preparing');
    await api('POST', `/api/runs/${run.id}/cancel`, {});
    const { run: follow } = await api(
      'POST',
      `/api/runs/${run.id}/rework`,
      { feedback: 'Neu anfangen' },
      201,
    );
    expect(follow.session_ref).toBeNull();
    await service.claim(host);
    const previousColumn = await columnOf(c.id);
    await service.finished(host.id, {
      type: 'finished',
      run_id: run.id,
      status: 'succeeded',
      exit_reason: null,
      result: { summary: 'Verspätet' },
      usage: null,
      session_ref: null,
    });
    expect(runsOf(c.id).map(({ status }) => status)).toEqual(['cancelled', 'claimed']);
    expect(await columnOf(c.id)).toBe(previousColumn);
    expect(comments(c.id)).not.toContain('Verspätet');
    await api('POST', `/api/runs/${follow.id}/cancel`, {});
    expect(app.ctx.repos.jobs.listByType('run')).toEqual([]);
  });

  test('repeated reports are stored once, foreign runners are ignored', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await card({});
    service.enqueue(c.id, { actor: 'system' });
    const { run } = (await service.claim(host))!;
    const message = {
      type: 'event' as const,
      run_id: run.id,
      seq: 0,
      event: { type: 'status' as const, payload: { status: 'preparing' as const } },
    };
    await service.event(host.id, message);
    await service.event(host.id, message);
    await service.event('01JF0000000000000000000000', { ...message, seq: 1 });
    expect(service.events(run.id)).toHaveLength(1);
    expect(await service.reconcile(host.id, [run.id])).toEqual({ cancel: [] });
  });
});

test('the stream replays events and follows the run', async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  await runner();
  const c = await card({ steps: [{ ask: 'ghp_0123456789abcdefghij ok?' }] });
  await move(c.id, 'Umsetzung');
  await statusIs(c.id, 'needs_input');
  const [run] = runsOf(c.id);
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const abort = new AbortController();
  const response = await fetch(`${url}/api/runs/${run!.id}/stream`, {
    headers: {
      cookie: Object.entries(cookies)
        .map((e) => e.join('='))
        .join('; '),
    },
    signal: abort.signal,
  });
  const reader = response.body!.getReader();
  let text = '';
  const read = async (needle: string) => {
    while (!text.includes(needle)) text += new TextDecoder().decode((await reader.read()).value);
  };
  await read('needs_input');
  await api('POST', `/api/runs/${run!.id}/input`, { text: 'ja' });
  await read('"succeeded"');
  expect(text).not.toContain('ghp_');
  abort.abort();
});

test('a refused start remains visible until a run has been queued or the card is moved', async () => {
  const c = await card({}, { body: '' });
  const workspace = async () => (await api('GET', '/api/workspace')).cards[0];
  await move(c.id, 'Umsetzung');
  expect(await workspace()).toMatchObject({
    blocked: true,
    missingBody: true,
    missingRepo: false,
    status: null,
  });
  await move(c.id, 'Bereit');
  expect((await workspace()).blocked).toBe(false);
  await api('POST', '/api/cards/' + c.id + '/runs', undefined, 409);
  await api('PATCH', '/api/cards/' + c.id, { body: 'Jetzt vollständig' });
  expect(await workspace()).toMatchObject({ blocked: true, missingBody: false });
  expect((await api('GET', '/api/cards/' + c.id + '/runs')).capacity.status).toBe('offline');
  await api('POST', '/api/cards/' + c.id + '/runs');
  expect(await workspace()).toMatchObject({ blocked: false, status: 'queued' });
});
