/** Fencing against double execution (HL-2): epochs, stale reports, a simulated partition. */
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  RUNNER_LOST_AFTER_MS,
  type Connection,
  type WireToRunner,
  type WireToServer,
} from '@runlane/runner-core';
import { RUNNER_VERSION } from '@runlane/runner-core/version';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import type { Card, Column } from '@runlane/shared';
import { isStaleEpoch } from './runners/fencing.ts';
import { runnerHub } from './runners/hub.ts';
import { runService } from './runs/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
let columns: Column[];

beforeEach(async () => {
  box = createSandbox();
  app = await createTestApp({ RUNLANE_DATA: join(box.root, 'server') });
  await app.ready();
  cookies = await loginOwner(app);
  const created = (
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { slug: 'demo', name: 'Demo' },
    })
  ).json();
  columns = created.columns;
  await app.inject({
    method: 'POST',
    url: '/api/projects/demo/repos',
    cookies,
    payload: { provider: 'local', name: 'demo', local_path: box.remote },
  });
});

afterEach(async () => {
  await app.close();
  box.remove();
});

async function newCard(): Promise<Card> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/projects/demo/cards',
    cookies,
    payload: {
      column_id: columns.find((c) => c.name === 'Bereit')!.id,
      title: 'Aufgabe',
      body: 'Tu was.',
      agent_config: { executor: 'fake' },
    },
  });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json().card;
}

const runsOf = (cardId: string) => app.ctx.repos.runs.listByCard(cardId);
const fakeHost = () =>
  app.ctx.repos.runners.create({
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
    limits: { max_parallel: 1, resources: {} },
  });

/** A runner connection as the hub sees it; `say` delivers a message and lets the hub finish. */
function fakeConnection() {
  const sent: WireToRunner[] = [];
  let receive: (data: string) => void = () => {};
  let closed: () => void = () => {};
  const connection: Connection = {
    send: (data) => sent.push(JSON.parse(data) as WireToRunner),
    onMessage: (listener) => (receive = listener),
    onClose: (listener) => (closed = listener),
    close: () => closed(),
  };
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    connection,
    sent,
    async say(message: WireToServer | Record<string, unknown>) {
      receive(JSON.stringify(message));
      await flush();
      await flush();
    },
    of: <T extends WireToRunner['type']>(type: T) =>
      sent.filter((m): m is Extract<WireToRunner, { type: T }> => m.type === type),
  };
}

const hello = (running: string[] = [], epochs?: Record<string, number>) => ({
  type: 'hello',
  protocol_version: 1,
  version: RUNNER_VERSION,
  capabilities: { executors: ['fake'], os: 'linux', tools: [], labels: [] },
  limits: { max_parallel: 1, resources: {} },
  running_runs: running,
  ...(epochs ? { run_epochs: epochs } : {}),
});

const logEvent = (run_id: string, seq: number, epoch?: number) => ({
  type: 'event',
  run_id,
  seq,
  ...(epoch === undefined ? {} : { epoch }),
  event: { type: 'log', payload: { level: 'info', message: 'weiter' } },
});

const statusEvent = (run_id: string, status: string, epoch?: number) => ({
  type: 'event',
  run_id,
  seq: 0,
  ...(epoch === undefined ? {} : { epoch }),
  event: { type: 'status', payload: { status } },
});

describe('epoch rule', () => {
  test('current epoch passes, other epochs are stale', () => {
    expect(isStaleEpoch(1, 1)).toBe(false);
    expect(isStaleEpoch(2, 1)).toBe(true);
    expect(isStaleEpoch(1, 2)).toBe(true);
    expect(isStaleEpoch(0, 0)).toBe(false);
  });

  test('a report without epoch counts only for a run that was never given up or handed out again', () => {
    expect(isStaleEpoch(undefined, undefined)).toBe(false);
    expect(isStaleEpoch(0, undefined)).toBe(false);
    expect(isStaleEpoch(1, undefined)).toBe(false);
    expect(isStaleEpoch(2, undefined)).toBe(true);
  });
});

describe('server side', () => {
  test('the epoch rises with the assignment and again when the run is given up', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await newCard();
    service.enqueue(c.id, { actor: 'system' });
    expect(runsOf(c.id)[0]!.epoch).toBe(0);
    const assignment = (await service.claim(host))!;
    expect(assignment.epoch).toBe(1);
    expect(runsOf(c.id)[0]!.epoch).toBe(1);
    await service.runnerLost(host.id);
    const [lost, retry] = runsOf(c.id);
    expect(lost).toMatchObject({ status: 'failed', exit_reason: 'runner_lost', epoch: 2 });
    expect(retry).toMatchObject({ status: 'queued', epoch: 0 });
    // The retry waits for its backoff (HL-7).
    expect(await service.claim(host)).toBeNull();
    app.ctx.repos.runs.update(retry!.id, { not_before: '2000-01-01T00:00:00.000Z' });
    expect((await service.claim(host))!.epoch).toBe(1);
  });

  test('a late result after the run was given up changes nothing', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await newCard();
    service.enqueue(c.id, { actor: 'system' });
    const { run, epoch } = (await service.claim(host))!;
    await service.runnerLost(host.id);
    const before = JSON.stringify(app.ctx.repos.runs.get(run.id));
    const eventsBefore = service.events(run.id).length;
    await service.event(host.id, {
      type: 'event',
      run_id: run.id,
      seq: 5,
      epoch,
      event: { type: 'usage', payload: { cost_usd: 9 } },
    });
    await service.finished(host.id, {
      type: 'finished',
      run_id: run.id,
      epoch,
      status: 'succeeded',
      exit_reason: null,
      result: { summary: 'doppelt' },
      usage: { cost_usd: 9 },
      session_ref: null,
    });
    expect(JSON.stringify(app.ctx.repos.runs.get(run.id))).toBe(before);
    expect(service.events(run.id)).toHaveLength(eventsBefore);
  });

  test('a report that arrives before the run is given up is stored, the same one after is not', async () => {
    const service = runService(app.ctx);
    const host = fakeHost();
    const c = await newCard();
    service.enqueue(c.id, { actor: 'system' });
    const { run, epoch } = (await service.claim(host))!;
    const report = (seq: number) =>
      service.event(host.id, {
        type: 'event',
        run_id: run.id,
        seq,
        epoch,
        event: { type: 'log', payload: { level: 'info', message: `s${seq}` } },
      });
    await report(0);
    const stored = service.events(run.id).length;
    await service.runnerLost(host.id);
    await report(1);
    // Only the status event of the loss itself was added.
    expect(service.events(run.id)).toHaveLength(stored + 1);
  });
});

describe('over the connection', () => {
  /** Silent for 90 s, then for longer than the grace period. */
  async function giveUp(hub: ReturnType<typeof runnerHub>, service: ReturnType<typeof runService>) {
    await hub.sweep(Date.now() + RUNNER_LOST_AFTER_MS + 1);
    service.sweep(Date.now() + app.ctx.config.runnerGraceMin * 60_000 + 1000);
  }

  async function work() {
    const service = runService(app.ctx);
    const hub = runnerHub(app.ctx);
    const c = await newCard();
    service.enqueue(c.id, { actor: 'system' });
    const old = fakeConnection();
    hub.accept(old.connection, { kind: 'embedded' });
    await old.say(hello());
    await old.say({ type: 'claim' });
    const assign = old.of('assign')[0]!;
    return { hub, service, c, old, assign, runId: assign.run.id };
  }

  test('partition: the old runner writes nothing after the run was handed out again', async () => {
    const { hub, service, c, old, assign, runId } = await work();
    expect(assign.epoch).toBe(1);
    await old.say(statusEvent(runId, 'preparing', assign.epoch));
    expect(runsOf(c.id)[0]!.status).toBe('preparing');

    // The network is gone for longer than the grace period.
    await giveUp(hub, service);
    const [lost, retry] = runsOf(c.id);
    expect(lost).toMatchObject({ status: 'failed', exit_reason: 'runner_lost', epoch: 2 });
    expect(retry!.status).toBe('queued');
    const eventsBefore = app.ctx.repos.runEvents.listByRun(runId, -1).length;

    // The runner is back and still works on the old assignment.
    const back = fakeConnection();
    hub.accept(back.connection, { kind: 'embedded' });
    await back.say(hello([runId], { [runId]: assign.epoch! }));
    expect(back.of('stale_epoch')).toEqual([{ type: 'stale_epoch', run_id: runId, epoch: 2 }]);
    await back.say(logEvent(runId, 1, assign.epoch));
    await back.say({
      type: 'finished',
      run_id: runId,
      epoch: assign.epoch,
      status: 'succeeded',
      exit_reason: null,
      result: { summary: 'doppelt' },
      usage: { cost_usd: 3 },
      session_ref: null,
    });
    expect(app.ctx.repos.runEvents.listByRun(runId, -1)).toHaveLength(eventsBefore);
    expect(app.ctx.repos.runs.get(runId)).toMatchObject({
      status: 'failed',
      exit_reason: 'runner_lost',
      result: null,
    });
    // The stale result is acknowledged, so the runner can drop it; one stop message only.
    expect(back.of('ack').filter((a) => a.ref === 'finished')).toHaveLength(1);
    expect(back.of('stale_epoch')).toHaveLength(1);
    const audit = app.ctx.repos.auditLog
      .listRecent(50)
      .filter((e) => e.action === 'run.report_fenced');
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain('doppelt');

    // Both sides end consistently: the new assignment is the only one that works.
    app.ctx.repos.runs.update(retry!.id, { not_before: '2000-01-01T00:00:00.000Z' });
    await back.say({ type: 'claim' });
    const next = back.of('assign')[0]!;
    expect(next.run.id).toBe(retry!.id);
    expect(next.epoch).toBe(1);
    await back.say(statusEvent(next.run.id, 'preparing', next.epoch));
    expect(app.ctx.repos.runs.get(retry!.id)!.status).toBe('preparing');
  });

  test('a stale event gets stale_epoch once and is dropped', async () => {
    const { hub, service, old, assign, runId } = await work();
    await giveUp(hub, service);
    const back = fakeConnection();
    hub.accept(back.connection, { kind: 'embedded' });
    await back.say(hello());
    await back.say(logEvent(runId, 3, assign.epoch));
    await back.say(logEvent(runId, 4, assign.epoch));
    expect(back.of('stale_epoch')).toHaveLength(1);
    expect(back.of('ack')).toHaveLength(0);
    expect(old.of('stale_epoch')).toHaveLength(0);
  });

  test('an older runner without epoch works until the run is given up, then it is stopped', async () => {
    const { hub, service, c, old, runId } = await work();
    await old.say(statusEvent(runId, 'preparing'));
    expect(runsOf(c.id)[0]!.status).toBe('preparing');
    expect(old.of('ack')).toHaveLength(1);

    await giveUp(hub, service);
    const back = fakeConnection();
    hub.accept(back.connection, { kind: 'embedded' });
    await back.say(hello([runId]));
    expect(back.of('cancel')).toEqual([{ type: 'cancel', run_id: runId }]);
    const eventsBefore = app.ctx.repos.runEvents.listByRun(runId, -1).length;
    await back.say(logEvent(runId, 7));
    expect(app.ctx.repos.runEvents.listByRun(runId, -1)).toHaveLength(eventsBefore);
    expect(back.of('cancel')).toHaveLength(1);
  });
});
