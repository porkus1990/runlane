/** Server, hub and runner together: embedded (in-process) and remote (real WebSocket). */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  connectWebSocket,
  createFakeExecutor,
  RunnerAgent,
  type Connection,
  type FakeScript,
  type RunnerOptions,
} from '@runlane/runner-core';
import {
  createSandbox,
  testCard,
  testProject,
  testRepo,
  type Sandbox,
} from '@runlane/runner-core/testing/git';
import type { RunUsage } from '@runlane/shared';
import { runFixture } from '@runlane/shared/fixtures/entities';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import type { Assignment } from './dispatcher.ts';
import { startEmbeddedRunner } from './embedded.ts';
import { runnerHub, type RunnerHub } from './hub.ts';
import { MemoryDispatcher } from './memory-dispatcher.ts';

let box: Sandbox;
let logs: string[];
let app: FastifyInstance;
let hub: RunnerHub;
let dispatcher: MemoryDispatcher;
let agents: RunnerAgent[];

beforeEach(async () => {
  box = createSandbox();
  logs = [];
  agents = [];
  app = await createTestApp(
    { RUNLANE_DATA: join(box.root, 'server'), RUNLANE_LOG_LEVEL: 'trace' },
    { write: (line) => logs.push(line) },
  );
  dispatcher = new MemoryDispatcher();
  hub = runnerHub(app.ctx);
  hub.setDispatcher(dispatcher);
});

afterEach(async () => {
  await Promise.all(agents.map((agent) => agent.stop()));
  await app.close();
  box.remove();
});

let runNumber = 0;
function assignment(script: FakeScript, patch: Partial<Assignment> = {}): Assignment {
  const n = ++runNumber;
  const id = `01JF000000000000000001${String(n).padStart(4, '0')}`;
  return {
    run: { ...runFixture, id, executor: 'fake', attempt: n },
    card: { ...testCard, number: n },
    project: testProject,
    repo: testRepo(box.remote),
    prompt: `Tu was.\n\`\`\`runlane-fake\n${JSON.stringify(script)}\n\`\`\``,
    mcp_config: null,
    secrets: {},
    limits: { max_runtime_min: 1, max_cost_usd: 5 },
    ...patch,
  };
}

const quick: Partial<RunnerOptions> = { heartbeatMs: 30, reconnectMinMs: 10, cancelGraceMs: 500 };

async function embedded(options: Partial<RunnerOptions> = {}): Promise<RunnerAgent> {
  const agent = await startEmbeddedRunner(app, {
    executors: [createFakeExecutor()],
    log: () => {},
    // Publishing has its own tests (runner-core/publish.test.ts).
    afterRun: undefined,
    ...quick,
    ...options,
  });
  agents.push(agent);
  return agent;
}

async function remote(options: Partial<RunnerOptions> = {}, onConnect?: (c: Connection) => void) {
  if (!app.server.listening) await app.listen({ port: 0, host: '127.0.0.1' });
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const secret = randomToken('wb_');
  const token = app.ctx.repos.apiTokens.create({
    name: 'PC-Runner',
    hash: hashToken(secret),
    scopes: ['runner'],
    expires_at: null,
  });
  const fatal: string[] = [];
  const agent = new RunnerAgent({
    connect: async () => {
      const connection = await connectWebSocket(url, secret);
      onConnect?.(connection);
      return connection;
    },
    executors: [createFakeExecutor()],
    dataDir: join(box.root, 'remote-runner'),
    limits: { max_parallel: 1, resources: {} },
    onFatal: (message) => fatal.push(message),
    ...quick,
    ...options,
  });
  agents.push(agent);
  await agent.start();
  return { agent, url, secret, token, fatal };
}

const until = (check: () => unknown) =>
  expect.poll(check, { timeout: 10_000, interval: 20 }).toBeTruthy();
const enqueue = (a: Assignment) => {
  const run = dispatcher.enqueue(a);
  hub.wake();
  return run;
};

describe('embedded runner', () => {
  test('redacts the tokens of a run, but not the address of the Git server', async () => {
    await embedded();
    const secrets = {
      WERKBANK_GIT_TOKEN: 'gitea-token-value',
      WERKBANK_GIT_BASE_URL: 'https://git.example.org',
    };
    const run = enqueue(assignment({ steps: [] }, { secrets }));
    await until(() => run.finished);
    const text = 'https://git.example.org/me/demo/pulls/1 gitea-token-value';
    expect(app.ctx.redactor.redact(text)).toBe(
      'https://git.example.org/me/demo/pulls/1 [redacted]',
    );
  });

  test('runs a code card in a worktree and reports events and result', async () => {
    await embedded();
    const run = enqueue(
      assignment({ steps: [{ message: 'Los.' }, { write: 'x.txt', content: '1' }] }),
    );
    await until(() => run.status === 'succeeded');
    expect(dispatcher.messages(run.assignment.run.id)).toEqual(['Los.']);
    expect([...run.events.keys()]).toEqual([0, 1, 2]);
    expect(run.workspace?.branch).toContain('runlane/demo-');
    expect(existsSync(join(run.workspace!.workdir, 'x.txt'))).toBe(true);
    expect(run.finished).toMatchObject({ session_ref: 'fake-session' });
    expect(app.ctx.repos.runners.list()).toMatchObject([
      { kind: 'embedded', name: 'Eingebaut', status: 'online' },
    ]);
  });

  test('answers a question', async () => {
    await embedded();
    const run = enqueue(assignment({ steps: [{ ask: 'Welche Farbe?' }] }));
    const id = run.assignment.run.id;
    await until(() => run.status === 'needs_input');
    expect(hub.input(id, 'Blau')).toBe(true);
    await until(() => run.status === 'succeeded');
    expect(dispatcher.messages(id)).toContain('Antwort: Blau');
  });

  test('cancels a run', async () => {
    await embedded();
    const run = enqueue(assignment({ steps: [{ sleep_ms: 60_000 }] }));
    await until(() => run.status === 'running');
    expect(hub.cancel(run.assignment.run.id)).toBe(true);
    await until(() => run.finished);
    expect(run.finished).toMatchObject({ status: 'cancelled', exit_reason: 'cancelled' });
  });

  test('a stopping runner reports its runs before it disconnects', async () => {
    const agent = await embedded();
    const run = enqueue(assignment({ steps: [{ sleep_ms: 60_000 }] }));
    await until(() => run.status === 'running');
    await agent.stop();
    await until(() => run.finished);
    expect(run.finished).toMatchObject({ status: 'failed', exit_reason: 'runner_stopped' });
    await until(() => app.ctx.repos.runners.list()[0]?.status === 'offline');
  });

  test('enforces runtime and cost limits', async () => {
    await embedded();
    const slow = enqueue(
      assignment(
        { steps: [{ sleep_ms: 60_000 }] },
        { limits: { max_runtime_min: 0.005, max_cost_usd: null } },
      ),
    );
    const costly = enqueue(
      assignment({
        steps: [{ event: { type: 'usage', payload: { cost_usd: 9 } } }, { sleep_ms: 60_000 }],
      }),
    );
    await until(() => slow.finished && costly.finished);
    expect(slow.status).toBe('timed_out');
    expect(costly.finished).toMatchObject({ status: 'failed', exit_reason: 'budget_exceeded' });
  });

  test('the runner stops a run at its token or turn limit (HL-4)', async () => {
    await embedded();
    const usage = (payload: RunUsage): FakeScript['steps'] => [
      { event: { type: 'usage', payload } },
      { sleep_ms: 60_000 },
    ];
    const tokens = enqueue(
      assignment(
        { steps: usage({ input_tokens: 70, output_tokens: 40 }) },
        { limits: { max_runtime_min: 1, max_cost_usd: null, max_tokens: 100 } },
      ),
    );
    const turns = enqueue(
      assignment(
        { steps: usage({ turns: 6 }) },
        { limits: { max_runtime_min: 1, max_cost_usd: null, max_turns: 5 } },
      ),
    );
    const within = enqueue(
      assignment(
        { steps: [{ event: { type: 'usage', payload: { turns: 5, output_tokens: 100 } } }] },
        { limits: { max_runtime_min: 1, max_cost_usd: null, max_turns: 5, max_tokens: 100 } },
      ),
    );
    await until(() => tokens.finished && turns.finished && within.finished);
    expect(tokens.finished).toMatchObject({ status: 'failed', exit_reason: 'tokens_exceeded' });
    expect(turns.finished).toMatchObject({ status: 'failed', exit_reason: 'turns_exceeded' });
    expect(within.finished).toMatchObject({ status: 'succeeded' });
  });

  test('runs the setup command and fails the run if it fails', async () => {
    await embedded();
    const project = { ...testProject, defaults: { setup_command: 'echo kaputt; exit 3' } };
    const run = enqueue(assignment({}, { project }));
    await until(() => run.finished);
    expect(run.finished).toMatchObject({ status: 'failed', exit_reason: 'prepare_failed' });
    expect(JSON.stringify([...run.events.values()])).toContain('kaputt');
  });

  test('never exceeds max_parallel', async () => {
    await embedded({ limits: { max_parallel: 1, resources: {} } });
    const first = enqueue(assignment({ steps: [{ ask: '?' }] }));
    const second = enqueue(assignment({}));
    await until(() => first.status === 'needs_input');
    expect(second.status).toBe('queued');
    expect(app.ctx.repos.runners.list()[0]?.status).toBe('busy');
    hub.input(first.assignment.run.id, 'ok');
    await until(() => second.status === 'succeeded');
  });

  test('secrets reach the agent but no event, database or log', async () => {
    await embedded();
    const secrets = { MY_KEY: 'very-secret-value', WERKBANK_GIT_TOKEN: 'git-only-secret' };
    const run = enqueue(
      assignment(
        { steps: [{ env: 'MY_KEY' }, { env: 'WERKBANK_GIT_TOKEN' }] },
        {
          secrets,
          repo: null,
          mcp_config: { werkbank_restrict: 'no_shell', mcpServers: {} },
          card: { ...testCard, kind: 'research' },
        },
      ),
    );
    await until(() => run.status === 'succeeded');
    expect(dispatcher.messages(run.assignment.run.id)).toEqual([
      'MY_KEY=[redacted]',
      'WERKBANK_GIT_TOKEN=',
    ]);
    expect(logs.join('')).not.toContain('secret-value');
    expect(logs.join('')).not.toContain('git-only');
  });
});

describe('remote runner', () => {
  test('single-use runner completes only after acknowledgement and takes no further work', async () => {
    const first = dispatcher.enqueue(assignment({}));
    const second = dispatcher.enqueue(assignment({}));
    let completed = false;
    await remote({
      onSingleRunComplete: () => {
        completed = true;
      },
    });
    await until(() => completed);
    expect(first.status).toBe('succeeded');
    expect(second.status).toBe('queued');
  });
  test('registers with its token and runs a card', async () => {
    const run = dispatcher.enqueue(assignment({ steps: [{ message: 'remote' }] }));
    const { token } = await remote();
    await until(() => run.status === 'succeeded');
    expect(app.ctx.repos.runners.list()).toMatchObject([
      { kind: 'remote', name: 'PC-Runner', token_id: token.id },
    ]);
    expect(app.ctx.repos.runners.list()[0]?.capabilities.executors).toEqual(['fake']);
    // Sent in `hello` and not dropped by the schema; `auto` is not a model.
    expect(app.ctx.repos.runners.list()[0]?.capabilities).toHaveProperty('models', { fake: [] });
  });

  test('loses nothing when the connection drops while working', async () => {
    let connection: Connection | undefined;
    const { agent } = await remote({ reconnectMinMs: 200 }, (c) => (connection = c));
    const run = enqueue(
      assignment({ steps: [{ message: 'a' }, { sleep_ms: 100 }, { message: 'b' }] }),
    );
    await until(() => dispatcher.messages(run.assignment.run.id).includes('a'));
    connection!.close();
    await until(() => run.status === 'succeeded');
    expect(dispatcher.messages(run.assignment.run.id)).toEqual(['a', 'b']);
    expect(agent.activeRuns).toBe(0);
  });

  test('a cancel while disconnected is delivered on reconnect', async () => {
    let connection: Connection | undefined;
    await remote({ reconnectMinMs: 200 }, (c) => (connection = c));
    const run = enqueue(assignment({ steps: [{ sleep_ms: 60_000 }] }));
    await until(() => run.status === 'running');
    connection!.close();
    dispatcher.cancel(run.assignment.run.id);
    await until(() => !hub.isConnected(run.runnerId!));
    expect(hub.cancel(run.assignment.run.id)).toBe(false);
    const agent = agents[0]!;
    await until(() => hub.isConnected(run.runnerId!) && agent.activeRuns === 0);
  });

  test('a silent runner is lost and its runs fail', async () => {
    const { agent } = await remote({ heartbeatMs: 60_000 });
    const run = enqueue(assignment({ steps: [{ sleep_ms: 60_000 }] }));
    await until(() => run.status === 'running');
    await hub.sweep(Date.now() + 91_000);
    expect(run).toMatchObject({ status: 'failed', exitReason: 'runner_lost' });
    // It comes back and is told to stop the run.
    await until(() => agent.activeRuns === 0);
  });

  test('deleting the token ends the connection', async () => {
    const { token, fatal } = await remote();
    await until(() => app.ctx.repos.runners.list()[0]?.status === 'online');
    app.ctx.repos.apiTokens.delete(token.id);
    await until(() => fatal.length > 0);
    expect(fatal[0]).toContain('Token');
  });

  test('a second runner with the same token is refused while the first is alive', async () => {
    const { url, secret, fatal } = await remote();
    await until(() => app.ctx.repos.runners.list()[0]?.status === 'online');
    const logs: string[] = [];
    const second = new RunnerAgent({
      connect: () => connectWebSocket(url, secret),
      executors: [],
      dataDir: join(box.root, 'second'),
      limits: { max_parallel: 1, resources: {} },
      log: (_level, message) => logs.push(message),
      reconnectMinMs: 5_000,
    });
    agents.push(second);
    await second.start();
    await until(() => logs.some((line) => line.includes('schon ein Runner verbunden')));
    expect(fatal).toEqual([]);
    expect(app.ctx.repos.runners.list()[0]?.status).toBe('online');
  });
});

describe('access to the endpoint', () => {
  const listen = async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  };
  const token = (scopes: ('runner' | 'api:write')[]) => {
    const secret = randomToken('wb_');
    app.ctx.repos.apiTokens.create({
      name: 'x',
      hash: hashToken(secret),
      scopes,
      expires_at: null,
    });
    return secret;
  };

  test('needs a token with the scope runner', async () => {
    const url = await listen();
    await expect(connectWebSocket(url, 'wb_wrong')).rejects.toThrow('Token');
    await expect(connectWebSocket(url, token(['api:write']))).rejects.toThrow('Token');
  });

  test('a logged-in browser is not a runner', async () => {
    const cookies = await loginOwner(app);
    const response = await app.inject({ url: '/api/runners/ws', cookies });
    expect(response.statusCode).toBe(403);
    const list = await app.inject({ url: '/api/runners', cookies });
    expect(list.json()).toEqual({ runners: [] });
  });

  test('rejects another protocol version with a clear message', async () => {
    const url = await listen();
    const socket = new WebSocket(url.replace('http', 'ws') + '/api/runners/ws', {
      headers: { Authorization: `Bearer ${token(['runner'])}` },
    });
    const answer = await new Promise<string>((resolve, reject) => {
      socket.on('open', () => socket.send('{"type":"hello","protocol_version":2}'));
      socket.on('message', (data) => resolve(String(data)));
      socket.on('error', reject);
    });
    expect(JSON.parse(answer)).toMatchObject({ type: 'error', code: 'protocol.incompatible' });
  });
});
