/** Orderly shutdown (HO-2): runs of the embedded runner, streams, time limit, second signal. */
import { Agent, get } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createFakeExecutor, type RunnerAgent } from '@runlane/runner-core';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import type { Column, Run } from '@runlane/shared';
import { createShutdown } from './lifecycle.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { runnerHub } from './runners/hub.ts';
import { RUNS_PER_CARD_KEY } from './runs/settings.ts';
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
  await agent?.stop();
  await app.close();
  box.remove();
});

const column = (name: string) => columns.find((c) => c.name === name)!.id;
const until = (check: () => unknown) =>
  expect.poll(check, { timeout: 10_000, interval: 20 }).toBeTruthy();

function deps(overrides: Partial<Parameters<typeof createShutdown>[0]> = {}) {
  const calls: string[] = [];
  const exit = vi.fn();
  const timers: Array<() => void> = [];
  return {
    calls,
    exit,
    timers,
    options: {
      app,
      embedded: null,
      closeDatabase: () => calls.push('db'),
      releaseLock: () => calls.push('lock'),
      timeoutMs: 25_000,
      exit,
      setTimer: (fn: () => void) => timers.push(fn),
      clearTimer: () => {},
      ...overrides,
    },
  };
}

describe('shutdown with a run on the embedded runner', () => {
  test('the run is interrupted and queued again without using up an attempt', async () => {
    agent = await startEmbeddedRunner(app, {
      executors: [createFakeExecutor()],
      log: () => {},
      heartbeatMs: 30,
      cancelGraceMs: 500,
    });
    app.ctx.repos.settings.setValue(RUNS_PER_CARD_KEY, 1);
    const response = await app.inject({
      method: 'POST',
      url: '/api/projects/demo/cards',
      cookies,
      payload: {
        column_id: column('Bereit'),
        title: 'Aufgabe',
        body: `Tu was.\n\n\`\`\`runlane-fake\n${JSON.stringify({ steps: [{ sleep_ms: 60_000 }] })}\n\`\`\``,
        agent_config: { executor: 'fake' },
      },
    });
    const card = response.json().card;
    await app.inject({
      method: 'POST',
      url: `/api/cards/${card.id}/move`,
      cookies,
      payload: { column_id: column('Umsetzung') },
    });
    await until(() => app.ctx.repos.runs.listByCard(card.id)[0]?.status === 'running');

    // The test app closes its database with the server; read the state right before that.
    const close = app.close.bind(app);
    let state!: { runs: Run[]; attempts: number; draining: boolean };
    app.close = (async () => {
      if (state) return close();
      const runs = app.ctx.repos.runs.listByCard(card.id);
      state = {
        runs,
        attempts: app.ctx.repos.jobs.findByRun(runs[1]!.id)!.attempts,
        draining: runnerHub(app.ctx).draining,
      };
      return close();
    }) as typeof app.close;
    const d = deps({ embedded: agent });
    const shutdown = createShutdown(d.options);
    await shutdown('SIGTERM');

    const [first, second] = state.runs;
    expect(first).toMatchObject({ status: 'cancelled', exit_reason: 'interrupted_by_shutdown' });
    // Even with a limit of one run per day the replacement exists; it is not handed out while draining.
    expect(second).toMatchObject({ status: 'queued', parent_run_id: first!.id });
    expect(state.draining).toBe(true);
    expect(state.attempts).toBe(0);
    expect(d.calls).toEqual(['db', 'lock']);
    expect(d.exit).toHaveBeenCalledWith(0);
  });

  test('runs of external runners are left alone', async () => {
    const runners = runnerHub(app.ctx).beginDrain();
    expect(runners).toEqual([]);
  });
});

describe('time limit and second signal', () => {
  test('a runner that never stops ends in a hard exit with a non-zero code', async () => {
    const d = deps({ embedded: { stop: () => new Promise<void>(() => {}) } });
    const shutdown = createShutdown(d.options);
    void shutdown('SIGTERM');
    expect(d.exit).not.toHaveBeenCalled();
    d.timers[0]!();
    expect(d.exit).toHaveBeenCalledWith(1);
    // The lock is dropped even on the hard path; the database stays untouched.
    expect(d.calls).toEqual(['lock']);
  });

  test('a second signal does not wait for the limit', async () => {
    const d = deps({ embedded: { stop: () => new Promise<void>(() => {}) } });
    const shutdown = createShutdown(d.options);
    void shutdown('SIGTERM');
    void shutdown('SIGTERM');
    expect(d.exit).toHaveBeenCalledWith(1);
    expect(d.exit).toHaveBeenCalledTimes(1);
  });

  test('a clean shutdown does not hard exit after the limit', async () => {
    const d = deps();
    const shutdown = createShutdown(d.options);
    await shutdown('SIGINT');
    d.timers[0]!();
    expect(d.exit).toHaveBeenCalledTimes(2);
    expect(d.exit).toHaveBeenNthCalledWith(1, 0);
  });
});

describe('streams', () => {
  test('the event stream ends with a shutdown event instead of being cut', async () => {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const cookie = Object.entries(cookies)
      .map(([key, value]) => `${key}=${value}`)
      .join('; ');
    const response = await fetch(`${address}/api/events`, { headers: { cookie } });
    const reader = response.body!.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await read()).toContain('connected');
    const d = deps();
    await createShutdown(d.options)('SIGTERM');
    expect(await read()).toBe('event: shutdown\ndata: {}\n\n');
    expect((await reader.read()).done).toBe(true);
  });
});

describe('configuration', () => {
  test('a connection that becomes idle while closing does not hold up the server', async () => {
    let release = () => {};
    let arrived = () => {};
    const inside = new Promise<void>((done) => (arrived = done));
    app.server.removeAllListeners('request');
    app.server.on('request', (_request, response) => {
      // Headers go out before the shutdown starts, so the answer cannot say `Connection: close`.
      response.writeHead(200, { 'content-length': '2' });
      response.write('o');
      release = () => response.end('k');
      arrived();
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const agent = new Agent({ keepAlive: true });
    const done = new Promise<void>((resolve) => {
      get({ port, host: '127.0.0.1', path: '/slow', agent }, (answer) => {
        answer.resume().on('end', resolve);
      });
    });
    await inside;
    const started = Date.now();
    const closed = app.close();
    setTimeout(release, 200);
    await done;
    await closed;
    expect(Date.now() - started).toBeLessThan(2000);
    agent.destroy();
  });

  test('the shutdown limit defaults to 25 seconds and accepts 5 to 120', async () => {
    const { loadConfig } = await import('./config.ts');
    expect(loadConfig({}).shutdownTimeoutSeconds).toBe(25);
    expect(loadConfig({ RUNLANE_SHUTDOWN_TIMEOUT_SECONDS: '120' }).shutdownTimeoutSeconds).toBe(
      120,
    );
    expect(() => loadConfig({ RUNLANE_SHUTDOWN_TIMEOUT_SECONDS: '4' })).toThrow();
    expect(() => loadConfig({ RUNLANE_SHUTDOWN_TIMEOUT_SECONDS: '121' })).toThrow();
  });
});

test('a spare connection that never sent a request does not hold up closing', async () => {
  const other = await createTestApp({ RUNLANE_DATA: join(box.root, 'spare') });
  await other.listen({ port: 0, host: '127.0.0.1' });
  const accepted = new Promise((done) => other.server.once('connection', done));
  const socket = connect((other.server.address() as AddressInfo).port, '127.0.0.1');
  socket.on('error', () => undefined);
  await accepted;
  const started = Date.now();
  await other.close();
  expect(Date.now() - started).toBeLessThan(3000);
  socket.destroy();
});
