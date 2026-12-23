/** The web terminal from the browser's side: who may connect, what arrives, what is audited. */
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  AsyncQueue,
  type Executor,
  type RunnerAgent,
  type RunOutcome,
  type TerminalControl,
} from '@runlane/runner-core';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import type { RunEventData } from '@runlane/shared';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

const SECRET = `ghp_${'Z'.repeat(24)}`;

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
let agent: RunnerAgent | null = null;
let controls: TerminalControl[];
let finish: () => void;

/** An executor with a "terminal" that only records what reaches it. */
const executor: Executor = {
  id: 'fake',
  detect: async () => ({ installed: true, version: '1', authenticated: true }),
  models: async () => [],
  async start(ctx) {
    const events = new AsyncQueue<RunEventData>();
    ctx.terminal!.state(false);
    ctx.terminal!.output(`Hallo ${SECRET} Welt\r\n`);
    const done = new Promise<RunOutcome>((resolve) => {
      finish = () => {
        events.end();
        resolve({
          status: 'succeeded',
          exit_reason: null,
          result: null,
          usage: null,
          session_ref: null,
        });
      };
    });
    return {
      events,
      sendInput: async () => {},
      cancel: async () => finish(),
      wait: () => done,
      terminal: (control) => {
        controls.push(control);
        if (control.type === 'takeover') ctx.terminal!.state(true);
      },
    };
  },
};

beforeEach(async () => {
  box = createSandbox();
  controls = [];
  app = await createTestApp({ RUNLANE_DATA: join(box.root, 'server') });
  await app.listen({ host: '127.0.0.1', port: 0 });
  cookies = await loginOwner(app);
});
afterEach(async () => {
  await agent?.stop();
  agent = null;
  await app.close();
  box.remove();
});

async function api(method: 'GET' | 'POST', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

async function startRun(): Promise<string> {
  const { columns } = await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
  await api('POST', '/api/projects/demo/repos', {
    provider: 'local',
    name: 'demo',
    local_path: box.remote,
  });
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: columns[1].id,
    title: 'Aufgabe',
    body: 'Tu was.',
    agent_config: { executor: 'fake' },
  });
  const { run } = await api('POST', `/api/cards/${card.id}/runs`);
  agent = await startEmbeddedRunner(app, { executors: [executor], log: () => {} });
  await expect
    .poll(() => app.ctx.repos.runs.get(run.id)?.status, { timeout: 3500 })
    .toBe('running');
  return run.id;
}

const address = () => `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
const cookieHeader = () =>
  Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');

/** HTTP status of a refused upgrade, 101 if it was accepted. */
function connect(runId: string, headers: Record<string, string>) {
  const socket = new WebSocket(`ws://${address()}/api/runs/${runId}/terminal`, { headers });
  const messages: Record<string, unknown>[] = [];
  socket.on('message', (data) => messages.push(JSON.parse(String(data))));
  const status = new Promise<number>((resolve) => {
    socket.on('open', () => resolve(101));
    socket.on('unexpected-response', (request, response) => {
      request.destroy();
      resolve(response.statusCode!);
    });
    socket.on('error', () => {});
  });
  return { socket, messages, status };
}

const owner = () => ({ cookie: cookieHeader(), origin: `http://${address()}` });

test('only the logged-in owner from the own page connects', async () => {
  const runId = await startRun();
  const { secret: token } = await api('POST', '/api/api-tokens', {
    name: 'alles',
    scopes: ['api:read', 'api:write', 'runner'],
    allow_global: true,
    confirm_global_write: true,
  });
  const refused = async (headers: Record<string, string>) => connect(runId, headers).status;

  expect(await refused({ origin: owner().origin })).toBe(401);
  expect(await refused({ authorization: `Bearer ${token}`, origin: owner().origin })).toBe(403);
  expect(await refused({ authorization: `Bearer ${token}`, ...owner() })).toBe(403);
  expect(await refused({ cookie: cookieHeader() })).toBe(403);
  expect(await refused({ cookie: cookieHeader(), origin: 'https://evil.example' })).toBe(403);
  expect(app.ctx.repos.auditLog.listRecent(50).map((e) => e.action)).not.toContain(
    'terminal.opened',
  );
  finish();
  await expect.poll(() => app.ctx.repos.runs.get(runId)?.status).toBe('succeeded');
  expect(await refused(owner())).toBe(409);
});

test('shows the redacted screen, forwards the fixed actions, audits and ends', async () => {
  const runId = await startRun();
  const { socket, messages, status } = connect(runId, owner());
  expect(await status).toBe(101);
  const screen = () => messages.map((m) => m.data ?? '').join('');
  await expect.poll(screen).toContain('Hallo [redacted] Welt');
  expect(screen()).not.toContain(SECRET);

  socket.send(JSON.stringify({ type: 'takeover' }));
  await expect.poll(() => messages.at(-1)).toEqual({ type: 'state', open: true, held: true });
  socket.send(JSON.stringify({ type: 'text', text: 'weiter' }));
  await expect
    .poll(() => controls)
    .toEqual([{ type: 'takeover' }, { type: 'text', text: 'weiter' }]);
  const audit = app.ctx.repos.auditLog.listRecent(50);
  expect(audit.filter((e) => e.target === runId).map((e) => e.action)).toEqual(
    expect.arrayContaining(['terminal.opened', 'terminal.taken_over']),
  );

  finish();
  await expect.poll(() => messages.at(-1)).toEqual({ type: 'state', open: false, held: false });

  // Anything but the fixed actions closes the connection.
  const closed = new Promise<number>((resolve) => socket.on('close', resolve));
  socket.send(JSON.stringify({ type: 'data', data: '!ls\r' }));
  expect(await closed).toBe(1003);
});

test('logging out ends the terminal', async () => {
  const runId = await startRun();
  const { socket, status } = connect(runId, owner());
  expect(await status).toBe(101);
  const closed = new Promise<number>((resolve) => socket.once('close', resolve));
  await api('POST', '/api/auth/logout');
  expect(await closed).toBe(1008);
  expect(controls).toEqual([]);
});
