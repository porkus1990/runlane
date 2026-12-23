/** Runner side of the durable outbox (HL-8): restart, resend, cap, deletion and disk failure. */
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runFixture } from '@runlane/shared/fixtures/entities';
import { createFakeExecutor, type FakeScript } from './executors/fake.ts';
import { OUTBOX_FILE, readOutbox, RunOutbox } from './outbox.ts';
import type { WireToRunner, WireToServer } from './protocol.ts';
import { RunnerAgent, type Assignment, type RunnerOptions } from './runner.ts';
import { createSandbox, testCard, testProject, testRepo, type Sandbox } from './testing/git.ts';
import type { Connection } from './transport.ts';

// Captured before the fake clock is installed: polling for real I/O (git) keeps real time.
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

/** Plays the server: welcomes, optionally hands out one assignment, acknowledges what it stores. */
class StubServer {
  received: WireToServer[] = [];
  online = true;
  /** Acknowledge events with a seq below this limit (and everything but events). */
  ackBelow = Infinity;
  #deliver: (data: string) => void = () => {};
  #closed: () => void = () => {};
  #assigned = false;

  assignment: Assignment | null;

  constructor(assignment: Assignment | null) {
    this.assignment = assignment;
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
    if (message.type === 'hello') {
      this.say({ type: 'welcome', runner_id: '01JF0000000000000000008888' });
    } else if (message.type === 'claim' && this.assignment && !this.#assigned) {
      this.#assigned = true;
      this.say(this.assignment);
    } else if (message.type === 'event' && message.seq < this.ackBelow) {
      this.say({ type: 'ack', run_id: message.run_id, ref: message.seq });
    } else if (message.type === 'workspace') {
      this.say({ type: 'ack', run_id: message.run_id, ref: 'workspace' });
    }
  }

  say(message: WireToRunner): void {
    this.#deliver(JSON.stringify(message));
  }

  cut(): void {
    this.online = false;
    this.#closed();
  }

  of<T extends WireToServer['type']>(type: T) {
    return this.received.filter((m): m is Extract<WireToServer, { type: T }> => m.type === type);
  }
}

let box: Sandbox;
let agents: RunnerAgent[];

beforeEach(() => {
  box = createSandbox();
  agents = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(async () => {
  for (const agent of agents) await agent.stop();
  vi.useRealTimers();
  box.remove();
});

const dataDir = () => join(box.root, 'runner');
const outboxPath = () => join(dataDir(), 'runs', RUN_ID, OUTBOX_FILE);

function assignment(script: FakeScript): Assignment {
  return {
    type: 'assign',
    run: { ...runFixture, id: RUN_ID, executor: 'fake', attempt: 1 },
    epoch: 2,
    card: testCard,
    project: testProject,
    repo: testRepo(box.remote),
    prompt: `Tu was.\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    mcp_config: null,
    secrets: {},
    limits: { max_runtime_min: 600, max_cost_usd: 5 },
  };
}

async function startRunner(
  server: StubServer,
  extra: Partial<RunnerOptions> = {},
): Promise<RunnerAgent> {
  const agent = new RunnerAgent({
    connect: server.connect,
    executors: [createFakeExecutor()],
    dataDir: dataDir(),
    limits: { max_parallel: 1, resources: {} },
    heartbeatMs: 1_000,
    reconnectMinMs: 100,
    cancelGraceMs: 500,
    selfFenceMs: 3_600_000,
    log: () => {},
    ...extra,
  });
  agents.push(agent);
  await agent.start();
  return agent;
}

const messages = (n: number) => Array.from({ length: n }, (_, i) => ({ message: `Zeile ${i}` }));
const eventTexts = (server: StubServer) =>
  server
    .of('event')
    .map((e) => (e.event.type === 'message' ? e.event.payload.text : null))
    .filter((t) => t !== null);

describe('restart of the runner', () => {
  test('a restart during a connection loss loses no result and resends only what was not acknowledged', async () => {
    const first = new StubServer(
      assignment({ steps: [...messages(5), { sleep_ms: 2_000_000_000 }] }),
    );
    first.ackBelow = 3; // The server stored seq 0..2 only.
    const runner = await startRunner(first);
    await until(() => eventTexts(first).length === 5);
    first.cut();
    // The runner goes down while offline: the run ends and its result is in the file only.
    await runner.stop();
    await until(() => readOutbox(outboxPath())?.pending.has('finished'));
    const onDisk = readOutbox(outboxPath())!;
    expect([...onDisk.pending.keys()].filter((k) => typeof k === 'number')).not.toContain(0);

    const second = new StubServer(null);
    await startRunner(second);
    await until(() => second.of('finished').length === 1);
    const seqs = second.of('event').map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(Math.min(...seqs)).toBe(3);
    expect(eventTexts(second)).toContain('Zeile 4');
    expect(second.of('finished')[0]).toMatchObject({
      run_id: RUN_ID,
      epoch: 2,
      exit_reason: 'runner_stopped',
    });

    // Not deleted before the server confirms the end.
    expect(existsSync(outboxPath())).toBe(true);
    second.say({ type: 'ack', run_id: RUN_ID, ref: 'finished' });
    expect(existsSync(outboxPath())).toBe(false);
    expect(existsSync(join(dataDir(), 'runs', RUN_ID))).toBe(false);
  });

  test('a run cut off by a crash is reported as failed after the restart', async () => {
    mkdirSync(join(dataDir(), 'runs', RUN_ID), { recursive: true });
    const outbox = new RunOutbox(outboxPath(), () => {});
    outbox.add(
      0,
      JSON.stringify({
        type: 'event',
        run_id: RUN_ID,
        seq: 0,
        epoch: 5,
        event: { type: 'message', payload: { role: 'assistant', text: 'Vor dem Absturz' } },
      }),
      true,
    );
    outbox.close();

    const server = new StubServer(null);
    await startRunner(server);
    await until(() => server.of('finished').length === 1);
    expect(eventTexts(server)).toEqual(['Vor dem Absturz']);
    expect(server.of('finished')[0]).toMatchObject({
      status: 'failed',
      exit_reason: 'runner_restarted',
      epoch: 5,
    });
  });

  test('the file of a normal run has mode 0600 and is gone after the end was acknowledged', async () => {
    const server = new StubServer(assignment({ steps: messages(2) }));
    await startRunner(server);
    await until(() => server.of('finished').length === 1);
    if (process.platform !== 'win32') expect(statSync(outboxPath()).mode & 0o777).toBe(0o600);
    server.say({ type: 'ack', run_id: RUN_ID, ref: 'finished' });
    expect(existsSync(outboxPath())).toBe(false);
    expect(readdirSync(join(dataDir(), 'runs'))).not.toContain(RUN_ID);
  });

  test('an acknowledgement of an unknown run is harmless', async () => {
    const server = new StubServer(null);
    await startRunner(server);
    await until(() => server.of('hello').length === 1);
    server.say({ type: 'ack', run_id: RUN_ID, ref: 'finished' });
    expect(existsSync(outboxPath())).toBe(false);
  });
});

describe('cap per run', () => {
  test('only plain output is summarised, status, usage and the result are kept', async () => {
    const usage = { type: 'usage' as const, payload: { turns: 1, cost_usd: 0.01 } };
    const server = new StubServer(
      assignment({
        steps: [...messages(10), { event: usage }, ...messages(10)],
        outcome: { result: { summary: 'Ergebnis bleibt.' } },
      }),
    );
    await startRunner(server, { outboxLimits: { maxEvents: 6 } });
    await until(() => server.of('finished').length === 1);

    const texts = eventTexts(server);
    // preparing, running and the first messages fill the cap; later lines are left out.
    expect(texts.length).toBeLessThan(20);
    expect(texts).not.toContain('Zeile 19');
    const events = server.of('event').map((e) => e.event);
    expect(events.some((e) => e.type === 'usage')).toBe(true);
    expect(events.filter((e) => e.type === 'status').length).toBeGreaterThanOrEqual(2);
    const logs = events.flatMap((e) => (e.type === 'log' ? [e.payload.message] : []));
    expect(logs.some((m) => m.includes('Obergrenze'))).toBe(true);
    const omitted = logs.find((m) => /^\d+ Ereignisse ausgelassen/.test(m));
    expect(omitted).toBeDefined();
    expect(Number.parseInt(omitted!, 10)).toBe(20 - texts.length);
    expect(server.of('finished')[0]!.result).toMatchObject({ summary: 'Ergebnis bleibt.' });
  });

  test('without a cap reached nothing is left out', async () => {
    const server = new StubServer(assignment({ steps: messages(10) }));
    await startRunner(server);
    await until(() => server.of('finished').length === 1);
    expect(eventTexts(server)).toHaveLength(10);
    const logs = server.of('event').filter((e) => e.event.type === 'log');
    expect(logs).toHaveLength(0);
  });

  test('the limits are read from the environment', async () => {
    vi.stubEnv('RUNLANE_RUNNER_EVENT_CAP', '4');
    try {
      const server = new StubServer(assignment({ steps: messages(10) }));
      await startRunner(server);
      await until(() => server.of('finished').length === 1);
      expect(eventTexts(server).length).toBeLessThan(10);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('disk failure', () => {
  test('a file that cannot be written ends the run with a clear reason, the result still arrives', async () => {
    // A directory where the outbox file belongs: opening it for appending fails.
    mkdirSync(outboxPath(), { recursive: true });
    const server = new StubServer(
      assignment({ steps: [...messages(2), { sleep_ms: 2_000_000_000 }] }),
    );
    const logs: string[] = [];
    await startRunner(server, { log: (_level, message) => logs.push(message) });
    await until(() => server.of('finished').length === 1);
    expect(server.of('finished')[0]).toMatchObject({
      status: 'failed',
      exit_reason: 'outbox_failed',
    });
    const texts = server
      .of('event')
      .flatMap((e) => (e.event.type === 'log' ? [e.event.payload.message] : []));
    expect(texts.some((m) => m.includes('Ausgangspuffer'))).toBe(true);
    expect(logs.some((m) => m.includes('Ausgangspuffer'))).toBe(true);
  });
});
