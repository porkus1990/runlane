/** Logging: request id, redaction in log lines and stored run events (HO-3). */
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { connectionPair } from '@runlane/runner-core';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import { RUNNER_PROTOCOL_VERSION } from '@runlane/shared';
import { genReqId } from './request-id.ts';
import { runnerHub } from './runners/hub.ts';
import { runService } from './runs/service.ts';
import { createTestApp, loginOwner, OWNER } from './testing/app.ts';

// Synthetic values in the shapes the redactor knows; none of them is a real credential.
const SECRETS = {
  anthropic: 'sk-test-0123456789abcdefghijklmnop',
  runToken: 'rlr_0123456789abcdefghijklmnopqrstuv',
  bearer: 'opaque-bearer-value-0123456789',
  password: 'hunter2-hunter2-hunter2',
  fromError: 'ghp_0123456789abcdefghijklmnop',
  fromAgent: 'sk-ant-agentoutput0123456789abcd',
};
const ALL = Object.values(SECRETS);

let lines: string[];
let app: FastifyInstance;
let box: Sandbox;

beforeEach(async () => {
  lines = [];
  box = createSandbox();
  app = await createTestApp(
    { RUNLANE_DATA: join(box.root, 'server') },
    { write: (l) => lines.push(l) },
  );
  app.get('/api/__boom', async () => {
    throw new Error(`upstream said ${SECRETS.fromError} and failed at /home/someone/secret/path`);
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  box.remove();
});

const leaked = (text: string) => ALL.filter((secret) => text.includes(secret));

describe('request id', () => {
  test('is generated and returned in the header when none is sent', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    const id = response.headers['x-request-id'];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('a valid incoming id is taken over and appears in every log line of the request', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/__boom',
      cookies: await loginOwner(app),
      headers: { 'x-request-id': 'proxy-id-12345' },
    });
    expect(response.headers['x-request-id']).toBe('proxy-id-12345');
    const mine = lines
      .map((l) => JSON.parse(l) as { reqId?: string; msg?: string })
      .filter((l) => l.reqId === 'proxy-id-12345');
    // Arrival, the failure with its error object, and completion all carry the id.
    expect(mine.map((l) => l.msg)).toEqual([
      'incoming request',
      'request failed',
      'request completed',
    ]);
  });

  test.each(['short', 'has space in it', 'new\nline-12345', 'x'.repeat(65), 'ümlaut-123456', ''])(
    'an invalid incoming id (%j) is replaced',
    (bad) => {
      expect(genReqId({ headers: { 'x-request-id': bad } } as never)).toMatch(/^[0-9a-f-]{36}$/);
    },
  );

  test('an id over the wire that is invalid is replaced in the response', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { 'x-request-id': 'a b' },
    });
    expect(response.headers['x-request-id']).not.toBe('a b');
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('error bodies carry request_id next to the unchanged error fields', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/__boom',
      cookies: await loginOwner(app),
      headers: { 'x-request-id': 'proxy-id-12345' },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: { code: 'common.internal', message: 'Interner Fehler.' },
      request_id: 'proxy-id-12345',
    });
    const unauthorized = await app.inject({ method: 'GET', url: '/api/cards/x' });
    expect(unauthorized.json().request_id).toBe(unauthorized.headers['x-request-id']);
    expect(unauthorized.json().error.code).toBeTruthy();
  });

  test('stack traces and paths stay in the log, never in the response', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/__boom',
      cookies: await loginOwner(app),
    });
    expect(response.body).not.toMatch(/\/home\/|\.ts:|at /);
    const entry = lines.map((l) => JSON.parse(l)).find((l) => l.err);
    expect(entry.err.type).toBe('Error');
    expect(entry.err.stack).toContain('failed at');
  });
});

describe('redaction', () => {
  test('secrets in headers, body, URL and error objects never reach a log line', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/auth/login?token=${SECRETS.anthropic}`,
      headers: {
        authorization: `Bearer ${SECRETS.bearer}`,
        cookie: `session=${SECRETS.runToken}`,
        'x-api-key': SECRETS.anthropic,
      },
      payload: { email: OWNER.email, password: SECRETS.password },
    });
    await app.inject({
      method: 'GET',
      url: '/api/__boom',
      cookies: await loginOwner(app),
      headers: { 'x-api-key': SECRETS.anthropic },
    });
    await app.inject({
      method: 'GET',
      url: '/api/cards/x',
      headers: { authorization: `Bearer ${SECRETS.bearer}` },
    });
    expect(lines.length).toBeGreaterThan(2);
    expect(leaked(lines.join('\n'))).toEqual([]);
    // The error object itself was logged, with its secret replaced.
    expect(lines.join('\n')).toContain('[redacted]');
  });

  test('agent output from a runner is redacted before it is stored and never logged', async () => {
    const cookies = await loginOwner(app);
    const send = async (method: 'POST', url: string, payload: object) => {
      const r = await app.inject({ method, url, cookies, payload });
      expect(r.statusCode, r.body).toBeLessThan(300);
      return r.json();
    };
    const created = await send('POST', '/api/projects', { slug: 'demo', name: 'Demo' });
    await send('POST', '/api/projects/demo/repos', {
      provider: 'local',
      name: 'demo',
      local_path: box.remote,
    });
    const { card } = await send('POST', '/api/projects/demo/cards', {
      column_id: created.columns[0].id,
      title: 'Aufgabe',
      body: 'x',
      agent_config: { executor: 'fake' },
    });

    const [remote, server] = connectionPair();
    runnerHub(app.ctx).accept(server, { kind: 'embedded' });
    remote.send(
      JSON.stringify({
        type: 'hello',
        protocol_version: RUNNER_PROTOCOL_VERSION,
        version: '0.0.1',
        capabilities: { executors: ['fake'], os: 'linux', tools: [], labels: [] },
        limits: { max_parallel: 1, resources: {} },
        running_runs: [],
      }),
    );
    await expect.poll(() => app.ctx.repos.runners.list().length).toBe(1);
    const host = app.ctx.repos.runners.list()[0]!;
    const service = runService(app.ctx);
    service.enqueue(card.id, { actor: 'system' });
    const { run } = (await service.claim(host))!;

    remote.send(
      JSON.stringify({
        type: 'event',
        run_id: run.id,
        seq: 0,
        event: {
          type: 'log',
          payload: {
            level: 'info',
            message: `token is ${SECRETS.fromAgent} and ${SECRETS.runToken}`,
          },
        },
      }),
    );
    await expect.poll(() => service.events(run.id).length).toBe(1);
    const stored = JSON.stringify(app.ctx.repos.runEvents.listByRun(run.id, -1));
    expect(leaked(stored)).toEqual([]);
    expect(stored).toContain('[redacted]');
    expect(leaked(lines.join('\n'))).toEqual([]);
  });
});

describe('log level', () => {
  test('defaults to info and accepts only known levels', async () => {
    const { loadConfig } = await import('./config.ts');
    expect(loadConfig({}).logLevel).toBe('info');
    expect(loadConfig({ RUNLANE_LOG_LEVEL: 'debug' }).logLevel).toBe('debug');
    expect(() => loadConfig({ RUNLANE_LOG_LEVEL: 'chatty' })).toThrow();
  });
});
