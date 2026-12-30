/**
 * Runner side of HL-9 (disk space before a run) and HL-11 (a cancel is only reported once the
 * agent's process group is gone). Real child processes are harmless `node` sleepers in their own
 * group; the tests end only those.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runFixture } from '@runlane/shared/fixtures/entities';
import { AsyncQueue } from './async-queue.ts';
import type { Executor, RunContext, RunHandle } from './executor.ts';
import { createFakeExecutor } from './executors/fake.ts';
import type { WireToRunner, WireToServer } from './protocol.ts';
import { RunnerAgent, type Assignment, type RunnerOptions } from './runner.ts';
import { createSandbox, testCard, testProject, testRepo, type Sandbox } from './testing/git.ts';
import type { Connection } from './transport.ts';

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
async function until(check: () => unknown): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (check()) return;
    await wait(10);
  }
  throw new Error('condition not reached');
}

const RUN_ID = '01JF0000000000000000009999';

class StubServer {
  received: WireToServer[] = [];
  #deliver: (data: string) => void = () => {};
  #assigned = false;
  readonly assignment: Assignment;
  constructor(assignment: Assignment) {
    this.assignment = assignment;
  }

  connect = async (): Promise<Connection> => ({
    send: (data) => this.#fromRunner(JSON.parse(data) as WireToServer),
    onMessage: (listener) => (this.#deliver = listener),
    onClose: () => {},
    close: () => {},
  });

  #fromRunner(message: WireToServer): void {
    this.received.push(message);
    if (message.type === 'hello') {
      this.say({ type: 'welcome', runner_id: '01JF0000000000000000008888' });
    } else if (message.type === 'claim' && !this.#assigned) {
      this.#assigned = true;
      this.say(this.assignment);
    } else if (message.type === 'event') {
      this.say({ type: 'ack', run_id: message.run_id, ref: message.seq });
    }
  }

  say(message: WireToRunner): void {
    this.#deliver(JSON.stringify(message));
  }

  finished() {
    return this.received.filter(
      (m): m is Extract<WireToServer, { type: 'finished' }> => m.type === 'finished',
    );
  }

  logs(): string[] {
    return this.received.flatMap((m) =>
      m.type === 'event' && m.event.type === 'log' ? [m.event.payload.message] : [],
    );
  }
}

let box: Sandbox;
let agents: RunnerAgent[];
let children: number[];

beforeEach(() => {
  box = createSandbox();
  agents = [];
  children = [];
});

afterEach(async () => {
  for (const pid of children) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
  for (const agent of agents) await agent.stop();
  box.remove();
});

const dataDir = () => join(box.root, 'runner');

function assignment(): Assignment {
  return {
    type: 'assign',
    run: { ...runFixture, id: RUN_ID, executor: 'fake', attempt: 1 },
    epoch: 1,
    card: testCard,
    project: testProject,
    repo: testRepo(box.remote),
    prompt: '```runlane-fake\n{"steps":[{"message":"hi"}]}\n```',
    mcp_config: null,
    secrets: {},
    limits: { max_runtime_min: 600, max_cost_usd: 5 },
  };
}

async function start(
  server: StubServer,
  executor: Executor,
  extra: Partial<RunnerOptions> = {},
): Promise<RunnerAgent> {
  const agent = new RunnerAgent({
    connect: server.connect,
    executors: [executor],
    dataDir: dataDir(),
    limits: { max_parallel: 1, resources: {} },
    heartbeatMs: 1_000,
    reconnectMinMs: 100,
    selfFenceMs: 3_600_000,
    storage: { minFreeBytes: 0 },
    log: () => {},
    ...extra,
  });
  agents.push(agent);
  await agent.start();
  return agent;
}

/**
 * An executor whose agent is a real child in its own group that ignores SIGTERM. `cancel` only
 * sends SIGTERM and `wait` never returns: the executor is "hanging".
 */
function stubbornExecutor(spawned: { pid?: number }): Executor {
  return {
    id: 'fake',
    restrictsTools: true,
    detect: async () => ({ installed: true, version: '1', authenticated: true }),
    models: async () => [{ id: 'auto', label: 'auto' }],
    async start(ctx: RunContext): Promise<RunHandle> {
      const child = spawn(
        process.execPath,
        ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);process.send('ready')"],
        { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
      );
      children.push(child.pid!);
      // A loaded machine can take longer than 100 ms just to bootstrap Node.
      // Signal cancellation only after the actual SIGTERM handler is installed.
      await once(child, 'message', { signal: AbortSignal.timeout(10_000) });
      child.disconnect();
      child.unref();
      spawned.pid = child.pid!;
      ctx.onSpawn?.(child.pid!);
      return {
        events: new AsyncQueue<never>(),
        sendInput: async () => {},
        cancel: async () => {
          try {
            process.kill(-child.pid!, 'SIGTERM');
          } catch {
            // gone
          }
        },
        wait: () => new Promise(() => {}),
      };
    },
  };
}

const alive = (pid: number) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('cancel is confirmed (HL-11)', () => {
  const quick = { cancelGraceMs: 50, cancelRetryMs: 10, cancelTimeoutMs: 3_000 };

  test('a process that ignores SIGTERM is killed, then the run is reported cancelled', async () => {
    const spawned: { pid?: number } = {};
    const server = new StubServer(assignment());
    await start(server, stubbornExecutor(spawned), quick);
    await until(() => spawned.pid);
    server.say({ type: 'cancel', run_id: RUN_ID });
    await until(() => server.finished().length === 1);

    expect(server.finished()[0]).toMatchObject({ status: 'cancelled', exit_reason: 'cancelled' });
    expect(alive(spawned.pid!)).toBe(false);
    expect(server.logs().some((m) => m.startsWith('cancel_pending'))).toBe(true);
    // The worktree is free again.
    expect(existsSync(join(dataDir(), 'locks', 'DEMO-1-1.lock'))).toBe(false);
  });

  test('a group that survives SIGKILL for a while keeps the run pending, then it is cancelled', async () => {
    const spawned: { pid?: number } = {};
    const server = new StubServer(assignment());
    let checks = 0;
    await start(server, stubbornExecutor(spawned), {
      ...quick,
      // Pretend the group lingers (uninterruptible sleep) for the first checks.
      groupAlive: () => ++checks <= 4,
    });
    await until(() => spawned.pid);
    const cancelledAt = Date.now();
    server.say({ type: 'cancel', run_id: RUN_ID });
    await until(() => server.finished().length === 1);
    const reportedAt = Date.now();

    expect(checks).toBeGreaterThan(4);
    expect(reportedAt - cancelledAt).toBeGreaterThanOrEqual(50 + 10 + 20);
    expect(server.finished()[0]).toMatchObject({ status: 'cancelled', exit_reason: 'cancelled' });
    expect(server.logs().filter((m) => m.startsWith('cancel_pending'))).toHaveLength(1);
  });

  test('a group that never goes ends with cancel_failed and its worktree stays locked', async () => {
    const spawned: { pid?: number } = {};
    const server = new StubServer(assignment());
    const agent = await start(server, stubbornExecutor(spawned), {
      cancelGraceMs: 50,
      cancelRetryMs: 10,
      cancelTimeoutMs: 250,
      groupAlive: () => true,
    });
    await until(() => spawned.pid);
    server.say({ type: 'cancel', run_id: RUN_ID });
    await until(() => server.finished().length === 1);

    expect(server.finished()[0]).toMatchObject({ status: 'failed', exit_reason: 'cancel_failed' });
    expect(server.logs().some((m) => m.startsWith('cancel_failed'))).toBe(true);
    expect(existsSync(join(dataDir(), 'locks', 'DEMO-1-1.lock'))).toBe(true);
    // The folder is not offered for removal while the agent may still write to it.
    expect(await agent.worktrees.listFinished()).toEqual([]);
    expect(existsSync(join(dataDir(), 'worktrees', 'DEMO-1-1'))).toBe(true);
  });

  test('an executor without an own process is reported as before', async () => {
    const server = new StubServer({
      ...assignment(),
      prompt: '```runlane-fake\n{"steps":[{"sleep_ms":2000000}]}\n```',
    });
    await start(server, createFakeExecutor(), quick);
    await until(() => server.received.some((m) => m.type === 'workspace'));
    server.say({ type: 'cancel', run_id: RUN_ID });
    await until(() => server.finished().length === 1);
    expect(server.finished()[0]).toMatchObject({ status: 'cancelled' });
    expect(server.logs().some((m) => m.startsWith('cancel_pending'))).toBe(false);
  });
});

describe('space before a run (HL-9)', () => {
  test('too little free space refuses the run with runner_disk_low and says why', async () => {
    const server = new StubServer(assignment());
    await start(server, createFakeExecutor(), {
      storage: { minFreeBytes: 500 * 1024 * 1024 },
      freeBytes: async () => 10 * 1024 * 1024,
    });
    await until(() => server.finished().length === 1);
    expect(server.finished()[0]).toMatchObject({
      status: 'failed',
      exit_reason: 'runner_disk_low',
    });
    expect(server.logs().join('\n')).toContain('RUNLANE_RUNNER_MIN_FREE_MB');
    expect(existsSync(join(dataDir(), 'worktrees', 'DEMO-1-1'))).toBe(false);
  });

  test('enough free space lets the run through', async () => {
    const server = new StubServer(assignment());
    await start(server, createFakeExecutor(), {
      storage: { minFreeBytes: 1024 },
      freeBytes: async () => 10 * 1024 * 1024,
    });
    await until(() => server.finished().length === 1);
    expect(server.finished()[0]).toMatchObject({ status: 'succeeded' });
  });

  async function leaveFinishedWorktree(): Promise<string> {
    const first = new StubServer(assignment());
    const one = await start(first, createFakeExecutor());
    await until(() => first.finished().length === 1);
    first.say({ type: 'ack', run_id: RUN_ID, ref: 'finished' });
    await one.stop();
    agents.pop();
    const worktree = join(dataDir(), 'worktrees', 'DEMO-1-1');
    expect(existsSync(worktree)).toBe(true);
    return worktree;
  }

  const secondRun = () =>
    new StubServer({
      ...assignment(),
      run: { ...runFixture, id: '01JF0000000000000000007777', executor: 'fake', attempt: 2 },
    });

  test('over quota the finished worktree and the idle mirror go and the run then starts', async () => {
    const worktree = await leaveFinishedWorktree();
    const second = secondRun();
    await start(second, createFakeExecutor(), { storage: { minFreeBytes: 0, maxBytes: 10_000 } });
    await until(() => second.finished().length === 1);
    expect(second.finished()[0]).toMatchObject({ status: 'succeeded' });
    expect(existsSync(worktree)).toBe(false);
  });

  test('the run is refused when removing is not enough', async () => {
    const worktree = await leaveFinishedWorktree();
    // Something the runner may not remove keeps the folder above the quota.
    writeFileSync(join(dataDir(), 'ballast'), 'x'.repeat(20_000));
    const second = secondRun();
    await start(second, createFakeExecutor(), { storage: { minFreeBytes: 0, maxBytes: 10_000 } });
    await until(() => second.finished().length === 1);
    expect(second.finished()[0]).toMatchObject({
      status: 'failed',
      exit_reason: 'runner_disk_low',
    });
    expect(second.logs().join('\n')).toContain('RUNLANE_RUNNER_MAX_GB');
    expect(existsSync(worktree)).toBe(false);
  });

  test('a running run is never removed to make room', async () => {
    const spawned: { pid?: number } = {};
    const server = new StubServer(assignment());
    const agent = await start(server, stubbornExecutor(spawned), {
      cancelGraceMs: 50,
      cancelRetryMs: 10,
    });
    await until(() => spawned.pid);
    expect(await agent.worktrees.listFinished()).toEqual([]);
  });
});
