/** Queue order, atomic assignment (HL-6) and automatic retries with backoff (HL-7). */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Card, Run, Runner } from '@runlane/shared';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { backoffMs, isTransientFailure, MAX_BACKOFF_MS } from './retry.ts';
import { runService } from './service.ts';
import { RUNS_PER_CARD_KEY } from './settings.ts';

let app: FastifyInstance;
let box: Sandbox;
let cookies: Awaited<ReturnType<typeof loginOwner>>;
let host: Runner;
let columnOf: Record<string, string>;
const T0 = new Date('2030-01-01T10:00:00.000Z');

async function setup(env: Record<string, string> = {}) {
  box = createSandbox();
  app = await createTestApp(env);
  await app.ready();
  cookies = await loginOwner(app);
  columnOf = {};
  host = app.ctx.repos.runners.create({
    name: 'weg',
    kind: 'remote',
    // A remote runner is only served with a valid runner token.
    token_id: app.ctx.repos.apiTokens.create({
      project_id: null,
      name: 'weg',
      hash: crypto.randomUUID(),
      scopes: ['runner'],
      expires_at: null,
    }).id,
    capabilities: { executors: ['fake'], os: 'linux', tools: [], labels: [] },
    limits: { max_parallel: 100, resources: {} },
  });
  app.ctx.repos.settings.setValue('max_parallel', 100);
}

afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  box.remove();
});

async function project(slug: string) {
  const created = (
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { slug, name: slug },
    })
  ).json();
  columnOf[slug] = created.columns.find((c: { name: string }) => c.name === 'Bereit').id;
  await app.inject({
    method: 'POST',
    url: `/api/projects/${slug}/repos`,
    cookies,
    payload: { provider: 'local', name: slug, local_path: box.remote },
  });
}

async function newCard(slug: string, priority = 'mittel'): Promise<Card> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/projects/${slug}/cards`,
    cookies,
    payload: {
      column_id: columnOf[slug],
      title: 'Aufgabe',
      body: 'Tu was.',
      priority,
      agent_config: { executor: 'fake' },
    },
  });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json().card;
}

/** Queues a run for a new card; `age` orders runs: lower = older. */
async function queued(slug: string, priority: string, age: number): Promise<Run> {
  const card = await newCard(slug, priority);
  const run = runService(app.ctx).enqueue(card.id, { actor: 'system' });
  return app.ctx.repos.runs.update(run.id, {
    created_at: new Date(T0.getTime() + age * 1000).toISOString(),
  })!;
}

async function drain(): Promise<string[]> {
  const order: string[] = [];
  for (;;) {
    const next = await runService(app.ctx).claim(host);
    if (!next) return order;
    order.push(next.run.id);
    // Finished at once, so neither the project nor the global limit holds the next one.
    app.ctx.repos.runs.update(next.run.id, { status: 'succeeded' });
  }
}

describe('queue order (HL-6)', () => {
  beforeEach(() => setup());

  test('priority comes before age', async () => {
    await project('a');
    const low = await queued('a', 'niedrig', 1);
    const mid = await queued('a', 'mittel', 2);
    const high = await queued('a', 'hoch', 3);
    expect(await drain()).toEqual([high.id, mid.id, low.id]);
  });

  test('within one priority the oldest run goes first', async () => {
    await project('a');
    const newer = await queued('a', 'mittel', 5);
    const older = await queued('a', 'mittel', 1);
    expect(await drain()).toEqual([older.id, newer.id]);
  });

  test('two projects take turns, one with many cards does not push the other back', async () => {
    await project('a');
    await project('b');
    const a = [await queued('a', 'mittel', 1), await queued('a', 'mittel', 2)];
    a.push(await queued('a', 'mittel', 3), await queued('a', 'mittel', 4));
    const b = [await queued('b', 'mittel', 10), await queued('b', 'mittel', 11)];
    // Several runs per project may work at once; the order then shows the turns.
    for (const p of app.ctx.repos.projects.list()) {
      app.ctx.repos.projects.update(p.id, { defaults: { max_parallel_runs: 10 } });
    }
    const service = runService(app.ctx);
    const order: string[] = [];
    for (let n = 0; n < 6; n++) order.push((await service.claim(host))!.run.id);
    expect(order).toEqual([a[0]!.id, b[0]!.id, a[1]!.id, b[1]!.id, a[2]!.id, a[3]!.id]);
  });

  test('the per-project limit still holds: a busy project is skipped, the other one is served', async () => {
    await project('a');
    await project('b');
    const a1 = await queued('a', 'mittel', 1);
    const a2 = await queued('a', 'mittel', 2);
    const b1 = await queued('b', 'mittel', 3);
    const service = runService(app.ctx);
    expect((await service.claim(host))!.run.id).toBe(a1.id);
    // Project a has max_parallel_runs 1 and a1 is still working.
    expect((await service.claim(host))!.run.id).toBe(b1.id);
    expect(await service.claim(host)).toBeNull();
    expect(app.ctx.repos.runs.get(a2.id)!.status).toBe('queued');
  });

  test('two concurrent claims never hand out the same run', async () => {
    await project('a');
    await project('b');
    const one = await queued('a', 'mittel', 1);
    const two = await queued('b', 'mittel', 2);
    const service = runService(app.ctx);
    const results = await Promise.all([service.claim(host), service.claim(host)]);
    const ids = results.map((r) => r?.run.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids.sort()).toEqual([one.id, two.id].sort());
    // The statement itself is atomic: a second take of the same run finds nothing.
    expect(
      app.ctx.repos.runs.claimQueued(one.id, { runner_id: host.id, session_ref: null }),
    ).toBeUndefined();
    expect(app.ctx.repos.runs.get(one.id)!.epoch).toBe(1);
  });

  test('the candidate query uses the queue index', async () => {
    const plan = app.ctx.repos.runs.queuedCandidatesPlan(T0.toISOString()).join('\n');
    expect(plan).toContain('runs_queue');
  });

  test('5000 waiting runs: a claim takes well under 100 ms', async () => {
    await project('a');
    await project('b');
    const cards: Card[] = [];
    for (const slug of ['a', 'b']) {
      const seed = await newCard(slug);
      cards.push(seed);
    }
    const db = app.ctx.db.$client;
    const projectId = (slug: string) =>
      app.ctx.repos.projects.list().find((p) => p.slug === slug)!.id;
    const columnId = (slug: string) => columnOf[slug]!;
    const insertCard = db.prepare(
      `INSERT INTO cards (id, created_at, updated_at, project_id, column_id, number, sort, title, priority) VALUES (?, ?, ?, ?, ?, ?, 0, 'x', 'mittel')`,
    );
    const insertRun = db.prepare(
      `INSERT INTO runs (id, created_at, updated_at, card_id, attempt, status, executor, prompt, epoch) VALUES (?, ?, ?, ?, 1, 'queued', 'fake', '', 0)`,
    );
    const insertJob = db.prepare(
      `INSERT INTO jobs (id, created_at, updated_at, type, payload, run_at, attempts, run_id) VALUES (?, ?, ?, 'run', '{}', ?, 0, ?)`,
    );
    const stamp = T0.toISOString();
    db.transaction(() => {
      for (let i = 0; i < 5000; i++) {
        const slug = i % 2 ? 'a' : 'b';
        const cardId = `card-${i}`;
        insertCard.run(cardId, stamp, stamp, projectId(slug), columnId(slug), 1000 + i);
        const runId = `run-${String(i).padStart(5, '0')}`;
        insertRun.run(runId, stamp, stamp, cardId);
        insertJob.run(`job-${i}`, stamp, stamp, stamp, runId);
      }
    })();
    const service = runService(app.ctx);
    const started = performance.now();
    const assignment = await service.claim(host);
    const elapsed = performance.now() - started;
    expect(assignment).not.toBeNull();
    expect(elapsed).toBeLessThan(100);
    expect(app.ctx.repos.runs.queuedCandidates(stamp).length).toBeLessThanOrEqual(200);
  });
});

describe('backoff and retries (HL-7)', () => {
  beforeEach(() => setup());

  test('wait times double with jitter and stop at 15 minutes', () => {
    const lo = () => 0;
    const hi = () => 0.999999;
    expect(backoffMs(1, 30, lo)).toBe(22_500);
    expect(backoffMs(1, 30, hi)).toBeLessThanOrEqual(37_500);
    expect(backoffMs(2, 30, lo)).toBe(45_000);
    expect(backoffMs(3, 30, lo)).toBe(90_000);
    expect(backoffMs(3, 30, hi)).toBeLessThanOrEqual(150_000);
    expect(backoffMs(10, 30, hi)).toBe(MAX_BACKOFF_MS);
    expect(backoffMs(10, 900, lo)).toBeLessThanOrEqual(MAX_BACKOFF_MS);
  });

  test('transient and final reasons are told apart', () => {
    for (const r of ['runner_lost', 'rate_limited', 'API Error: 429 rate limit', 'ECONNRESET']) {
      expect(isTransientFailure(r), r).toBe(true);
    }
    for (const r of [
      'budget_exceeded',
      'tokens_exceeded',
      'turns_exceeded',
      'parked_expired',
      'timed_out',
      'cancelled',
      'not_completed',
      'prepare_failed',
      null,
    ]) {
      expect(isTransientFailure(r), String(r)).toBe(false);
    }
  });

  async function loseWith(_cardId: string) {
    const service = runService(app.ctx);
    const got = await service.claim(host);
    expect(got).not.toBeNull();
    await service.runnerLost(host.id);
    return runService(app.ctx);
  }

  test('a lost run is retried with a growing wait, at most three times', async () => {
    await project('a');
    app.ctx.repos.settings.setValue(RUNS_PER_CARD_KEY, 10);
    const service = runService(app.ctx);
    service.random = () => 0.5; // exactly the base without jitter
    const card = await newCard('a');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    service.enqueue(card.id, { actor: 'system' });
    const waits: number[] = [];
    for (let n = 1; n <= 4; n++) {
      await loseWith(card.id);
      const runs = app.ctx.repos.runs.listByCard(card.id);
      const next = runs.at(-1)!;
      if (n === 4) {
        expect(next.status).toBe('failed');
        break;
      }
      expect(next.status).toBe('queued');
      waits.push(Date.parse(next.not_before!) - Date.now());
      // Not before its time ...
      expect(await service.claim(host)).toBeNull();
      vi.setSystemTime(Date.parse(next.not_before!));
    }
    expect(waits).toEqual([30_000, 60_000, 120_000]);
    expect(app.ctx.repos.runs.listByCard(card.id)).toHaveLength(4);
  });

  test('the wait survives a restart: it is in the database', async () => {
    await project('a');
    const service = runService(app.ctx);
    const card = await newCard('a');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    service.enqueue(card.id, { actor: 'system' });
    await loseWith(card.id);
    const retry = app.ctx.repos.runs.listByCard(card.id).at(-1)!;
    expect(Date.parse(retry.not_before!)).toBeGreaterThan(T0.getTime());
    // A new service object (as after a restart) reads the same time from the row.
    const fresh = new (service.constructor as typeof import('./service.ts').RunService)(app.ctx);
    expect(await fresh.claim(host)).toBeNull();
    vi.setSystemTime(Date.parse(retry.not_before!) + 1);
    expect((await fresh.claim(host))?.run.id).toBe(retry.id);
  });

  test('RUNLANE_RETRY_MAX_ATTEMPTS=0 turns retries off', async () => {
    await app.close();
    await setup({ RUNLANE_RETRY_MAX_ATTEMPTS: '0' });
    await project('a');
    const service = runService(app.ctx);
    const card = await newCard('a');
    service.enqueue(card.id, { actor: 'system' });
    await loseWith(card.id);
    expect(app.ctx.repos.runs.listByCard(card.id).map((r) => r.status)).toEqual(['failed']);
  });

  test('a final failure is not repeated', async () => {
    await project('a');
    const service = runService(app.ctx);
    const card = await newCard('a');
    const run = service.enqueue(card.id, { actor: 'system' });
    const got = (await service.claim(host))!;
    await service.finished(host.id, {
      type: 'finished',
      run_id: got.run.id,
      epoch: got.epoch,
      status: 'failed',
      exit_reason: 'executor_error',
      usage: {},
    } as never);
    expect(app.ctx.repos.runs.get(run.id)!.status).toBe('failed');
    expect(app.ctx.repos.runs.listByCard(card.id)).toHaveLength(1);
  });

  test('a transient failure reported by the runner is retried', async () => {
    await project('a');
    const service = runService(app.ctx);
    const card = await newCard('a');
    service.enqueue(card.id, { actor: 'system' });
    const got = (await service.claim(host))!;
    await service.finished(host.id, {
      type: 'finished',
      run_id: got.run.id,
      epoch: got.epoch,
      status: 'failed',
      exit_reason: 'rate_limited',
      usage: {},
    } as never);
    const runs = app.ctx.repos.runs.listByCard(card.id);
    expect(runs.map((r) => r.status)).toEqual(['failed', 'queued']);
    expect(runs[1]!.not_before).not.toBeNull();
  });

  test('the daily limit of the card still applies', async () => {
    await project('a');
    app.ctx.repos.settings.setValue(RUNS_PER_CARD_KEY, 1);
    const service = runService(app.ctx);
    const card = await newCard('a');
    service.enqueue(card.id, { actor: 'system' });
    await loseWith(card.id);
    expect(app.ctx.repos.runs.listByCard(card.id).map((r) => r.status)).toEqual(['failed']);
  });
});
