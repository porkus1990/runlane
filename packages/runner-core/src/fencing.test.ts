/** Runner side of the fencing (HL-2): epochs on every report and self-fencing without a server. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runFixture } from '@runlane/shared/fixtures/entities';
import { createFakeExecutor, type FakeScript } from './executors/fake.ts';
import {
  RUNNER_LOST_AFTER_MS,
  RUNNER_SELF_FENCE_AFTER_MS,
  type WireToRunner,
  type WireToServer,
} from './protocol.ts';
import { RunnerAgent, type Assignment } from './runner.ts';
import { MIN_SELF_FENCE_SECONDS, selfFenceMs } from './self-fence.ts';
import { createSandbox, testCard, testProject, testRepo, type Sandbox } from './testing/git.ts';
import type { Connection } from './transport.ts';

// Captured before the fake clock is installed: polling for real I/O (git) must keep real time.
const realSetTimeout = globalThis.setTimeout;
const real = (ms: number) => new Promise<void>((done) => realSetTimeout(done, ms));
async function until(check: () => unknown): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (check()) return;
    await real(5);
  }
  throw new Error('condition not reached');
}

const RUN_ID = '01JF0000000000000000009999';

/** Plays the server: welcomes, hands out one assignment, records everything the runner sends. */
class StubServer {
  received: WireToServer[] = [];
  online = true;
  #deliver: (data: string) => void = () => {};
  #closed: () => void = () => {};
  #assigned = false;

  assignment: Assignment;
  opts: { welcome?: boolean };

  constructor(assignment: Assignment, opts: { welcome?: boolean } = {}) {
    this.assignment = assignment;
    this.opts = opts;
  }

  connect = async (): Promise<Connection> => {
    if (!this.online) throw new Error('offline');
    return {
      send: (data) => this.#fromRunner(JSON.parse(data) as WireToServer),
      onMessage: (listener) => (this.#deliver = listener),
      onClose: (listener) => (this.#closed = listener),
      close: () => {},
    };
  };

  #fromRunner(message: WireToServer): void {
    this.received.push(message);
    if (message.type === 'hello' && this.opts.welcome !== false) {
      this.say({ type: 'welcome', runner_id: '01JF0000000000000000008888' });
    } else if (message.type === 'claim' && !this.#assigned) {
      this.#assigned = true;
      this.say(this.assignment);
    }
  }

  say(message: WireToRunner): void {
    this.#deliver(JSON.stringify(message));
  }

  /** The network is gone: the connection closes and new attempts fail. */
  cut(): void {
    this.online = false;
    this.#closed();
  }

  of<T extends WireToServer['type']>(type: T) {
    return this.received.filter((m): m is Extract<WireToServer, { type: T }> => m.type === type);
  }
}

let box: Sandbox;
let agent: RunnerAgent | null;

beforeEach(() => {
  box = createSandbox();
  agent = null;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(async () => {
  await agent?.stop();
  vi.useRealTimers();
  box.remove();
});

function assignment(epoch: number | undefined, script: FakeScript = {}): Assignment {
  return {
    type: 'assign',
    run: { ...runFixture, id: RUN_ID, executor: 'fake', attempt: 1 },
    ...(epoch === undefined ? {} : { epoch }),
    card: testCard,
    project: testProject,
    repo: testRepo(box.remote),
    prompt: `Tu was.\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    mcp_config: null,
    secrets: {},
    limits: { max_runtime_min: 600, max_cost_usd: 5 },
  };
}

const HANG: FakeScript = { steps: [{ message: 'Los.' }, { sleep_ms: 2_000_000_000 }] };

async function startRunner(server: StubServer, selfFence = 60_000): Promise<RunnerAgent> {
  agent = new RunnerAgent({
    connect: server.connect,
    executors: [createFakeExecutor()],
    dataDir: join(box.root, 'runner'),
    limits: { max_parallel: 1, resources: {} },
    heartbeatMs: 1_000,
    reconnectMinMs: 100,
    cancelGraceMs: 500,
    selfFenceMs: selfFence,
    log: () => {},
  });
  await agent.start();
  return agent;
}

const running = (server: StubServer) =>
  server.of('event').some((e) => e.event.type === 'status' && e.event.payload.status === 'running');

describe('epoch on every report', () => {
  test('events, workspace, hello and heartbeat carry the epoch of the assignment', async () => {
    const server = new StubServer(assignment(4, HANG));
    await startRunner(server);
    await until(() => running(server));
    expect(server.of('workspace')[0]).toMatchObject({ run_id: RUN_ID, epoch: 4 });
    for (const event of server.of('event')) expect(event.epoch).toBe(4);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(server.of('heartbeat').at(-1)).toMatchObject({ run_epochs: { [RUN_ID]: 4 } });
    server.cut();
    server.online = true;
    await vi.advanceTimersByTimeAsync(200);
    await until(() => server.of('hello').length === 2);
    expect(server.of('hello')[1]).toMatchObject({
      running_runs: [RUN_ID],
      run_epochs: { [RUN_ID]: 4 },
    });
  });

  test('a server without epoch (older) gets reports without epoch', async () => {
    const server = new StubServer(assignment(undefined, HANG));
    await startRunner(server);
    await until(() => running(server));
    for (const message of server.received) expect(message).not.toHaveProperty('epoch');
    expect(server.of('heartbeat').every((h) => h.run_epochs === undefined)).toBe(true);
  });
});

describe('self-fencing', () => {
  test('the agent ends after the window without server, the work stays local and is reported later', async () => {
    const server = new StubServer(assignment(1, HANG));
    const runner = await startRunner(server, 60_000);
    await until(() => running(server));
    const workdir = server.of('workspace')[0]!.workdir;
    expect(existsSync(workdir)).toBe(true);

    server.cut();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(runner.activeRuns).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await until(() => runner.activeRuns === 0);

    // Branch and worktree are not touched.
    expect(existsSync(workdir)).toBe(true);
    const sentBefore = server.received.length;

    // Back online: only the end of the run is reported, no old events.
    server.online = true;
    await vi.advanceTimersByTimeAsync(60_000);
    await until(() => server.of('hello').length === 2);
    await until(() => server.of('finished').length === 1);
    expect(server.of('finished')[0]).toMatchObject({
      run_id: RUN_ID,
      epoch: 1,
      status: 'failed',
      exit_reason: 'self_fenced',
    });
    expect(
      server.received.slice(sentBefore).filter((m) => m.type === 'event' || m.type === 'workspace'),
    ).toEqual([]);
    expect(existsSync(workdir)).toBe(true);
  });

  test('a reconnect within the window keeps the agent running', async () => {
    const server = new StubServer(assignment(1, HANG));
    const runner = await startRunner(server, 60_000);
    await until(() => running(server));
    server.cut();
    await vi.advanceTimersByTimeAsync(30_000);
    server.online = true;
    await vi.advanceTimersByTimeAsync(30_000);
    await until(() => server.of('hello').length === 2);
    // The earlier deadline has passed by now, a new disconnect starts a fresh window.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runner.activeRuns).toBe(1);
  });

  test('the default window is the lease window plus 30 seconds', () => {
    expect(RUNNER_SELF_FENCE_AFTER_MS).toBe(RUNNER_LOST_AFTER_MS + 30_000);
    expect(selfFenceMs(undefined)).toBe(RUNNER_SELF_FENCE_AFTER_MS);
    expect(selfFenceMs('300')).toBe(300_000);
    for (const bad of ['', 'abc', '-5', String(MIN_SELF_FENCE_SECONDS - 1), 'NaN']) {
      expect(selfFenceMs(bad)).toBe(RUNNER_SELF_FENCE_AFTER_MS);
    }
  });
});

describe('stale_epoch from the server', () => {
  test('stops the agent, sends nothing more but the end, keeps the worktree', async () => {
    const server = new StubServer(assignment(1, HANG));
    const runner = await startRunner(server);
    await until(() => running(server));
    const workdir = server.of('workspace')[0]!.workdir;
    const events = server.of('event').length;

    server.say({ type: 'stale_epoch', run_id: RUN_ID, epoch: 3 });
    await until(() => server.of('finished').length === 1);
    expect(server.of('finished')[0]).toMatchObject({
      epoch: 1,
      status: 'failed',
      exit_reason: 'self_fenced',
    });
    expect(server.of('event')).toHaveLength(events);
    expect(runner.activeRuns).toBe(0);
    expect(existsSync(workdir)).toBe(true);

    // The server drops the report and acknowledges: the run is forgotten.
    server.say({ type: 'ack', run_id: RUN_ID, ref: 'finished' });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(server.of('heartbeat').at(-1)!.running_runs).toEqual([]);
  });

  test('a stale_epoch for an unknown run is ignored', async () => {
    const server = new StubServer(assignment(1, HANG));
    const runner = await startRunner(server);
    await until(() => running(server));
    server.say({ type: 'stale_epoch', run_id: '01JF0000000000000000007777', epoch: 2 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runner.activeRuns).toBe(1);
  });

  test('cancel from the server still ends the run as cancelled', async () => {
    const server = new StubServer(assignment(1, HANG));
    await startRunner(server);
    await until(() => running(server));
    server.say({ type: 'cancel', run_id: RUN_ID });
    await until(() => server.of('finished').length === 1);
    expect(server.of('finished')[0]).toMatchObject({ status: 'cancelled', epoch: 1 });
  });
});
