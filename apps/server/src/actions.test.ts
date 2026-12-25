/**
 * Actions and research without a repository (PLAN 6.6), end to end: run service, runner, executor
 * `agent-sdk` with a stand-in for the SDK that talks to the Runlane MCP server like the real one.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Executor, type RunnerAgent } from '@runlane/runner-core';
import { createSandbox, type Sandbox } from '@runlane/runner-core/testing/git';
import type { Card, Column, Run } from '@runlane/shared';
import { agentSdkEnv, createAgentSdkExecutor } from './executors/agent-sdk.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

// Real HTTP, git and a runner: slow on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const API_KEY = `sk-ant-api03-${'a'.repeat(40)}`;

type Call = (name: string, args: object) => Promise<Record<string, unknown> | string>;
type Script = (call: Call, options: Options) => Promise<string>;

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
// Not every test starts a runner.
let runner: RunnerAgent | undefined;
let columns: Column[];
let script: Script;
let seen: { prompt: string; options: Options }[];

/** The messages the SDK yields, around the script of the test. */
async function* fakeQuery({
  prompt,
  options,
}: {
  prompt: string;
  options: Options;
}): AsyncGenerator<SDKMessage> {
  seen.push({ prompt, options });
  const server = options.mcpServers!.werkbank as { url: string; headers: Record<string, string> };
  const client = new Client({ name: 'fake-sdk', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: server.headers },
    }),
  );
  const message = (value: object) => value as unknown as SDKMessage;
  yield message({ type: 'system', subtype: 'init', session_id: 'sdk-1', apiKeySource: 'user' });
  const call: Call = async (name, args) => {
    const result = await client.callTool({ name, arguments: { ...args } });
    const text = (result.content as { text: string }[]).map((c) => c.text).join('');
    return text.startsWith('{') ? JSON.parse(text) : text;
  };
  const summary = await script(call, options);
  await client.close();
  yield message({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: summary,
    total_cost_usd: 0.02,
    session_id: 'sdk-1',
    usage: { input_tokens: 10, output_tokens: 5 },
  });
}

beforeEach(async () => {
  box = createSandbox();
  seen = [];
  app = await createTestApp({ RUNLANE_DATA: join(box.root, 'server') });
  await app.listen({ port: 0, host: '127.0.0.1' });
  cookies = await loginOwner(app);
  columns = (await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' })).columns;
  await api('POST', '/api/connections', { type: 'anthropic', name: 'API', secret: API_KEY });
});

afterEach(async () => {
  await runner?.stop();
  runner = undefined;
  await app.close();
  box.remove();
});

async function start(
  executors: Executor[] = [createAgentSdkExecutor({ dataDir: box.root, query: fakeQuery })],
) {
  runner = await startEmbeddedRunner(app, { executors, log: () => {}, heartbeatMs: 30 });
  await expect.poll(() => app.ctx.repos.runners.list()[0]?.status).toBe('online');
}

async function api(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

async function card(patch: object = {}): Promise<Card> {
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: columns.find((c) => c.name === 'Bereit')!.id,
    kind: 'action',
    title: 'Mail an Max',
    body: 'Das Treffen ist auf Donnerstag verschoben.',
    ...patch,
  });
  return card;
}

const run = async (id: string) => api('POST', `/api/cards/${id}/runs`, {});
const runsOf = (id: string) => app.ctx.repos.runs.listByCard(id);
const columnOf = (id: string) =>
  columns.find((c) => c.id === app.ctx.repos.cards.get(id)!.column_id)!.name;
const columnRole = (id: string) =>
  columns.find((c) => c.id === app.ctx.repos.cards.get(id)!.column_id)!.role;
const statusIs = (id: string, status: Run['status']) =>
  expect.poll(() => runsOf(id)[0]?.status, { timeout: 10_000, interval: 20 }).toBe(status);

/** The run of the plan waits without an agent; the decision starts the run that continues it. */
async function decide(id: string, status: 'approved' | 'rejected', note?: string) {
  await statusIs(id, 'awaiting_approval');
  const approval = app.ctx.repos.approvals.listPending()[0]!;
  expect(approval.kind).toBe('plan');
  await api('POST', `/api/approvals/${approval.id}/decision`, {
    decision: status,
    hash: approval.request.hash,
    ...(note ? { note } : {}),
  });
  // Rejected without a note: the run is over, no agent starts again.
  if (status === 'rejected' && !note) return;
  await expect.poll(() => runsOf(id).length).toBe(2);
  await expect.poll(() => runsOf(id)[1]?.status, { timeout: 10_000 }).toBe('succeeded');
}

test('an action is planned, approved, carried out and done, without a repository', async () => {
  // The project has a repository; an action must not touch it.
  await api('POST', '/api/projects/demo/repos', {
    provider: 'local',
    name: 'demo',
    local_path: box.remote,
  });
  await start();
  script = async (call) => {
    if (seen.length > 1) {
      await call('report_result', { summary: 'Gesendet, Message-ID 42.', completed: true });
      return 'Gesendet, Message-ID 42.';
    }
    await call('request_approval', {
      kind: 'plan',
      title: 'Mail senden',
      text: 'An Max: Treffen am Donnerstag.',
    });
    return 'Warte auf die Freigabe.';
  };
  const item = await card();
  await run(item.id);
  await decide(item.id, 'approved');

  const [, done] = runsOf(item.id);
  // The run that carries out the approved plan is not asked to plan again.
  expect(seen[1]!.prompt).toContain('Freigegeben');
  expect(seen[1]!.prompt).not.toContain('Erstelle zuerst einen Plan');
  // Done means: the plan is carried out, not that nothing is left for people.
  expect(seen[1]!.prompt).toContain('Dein Auftrag in diesem Lauf ist genau dieser Plan');
  expect(done).toMatchObject({ executor: 'agent-sdk', branch: null, session_ref: 'sdk-1' });
  expect(done!.usage?.cost_usd).toBeDefined();
  expect(done!.result).toEqual({ summary: 'Gesendet, Message-ID 42.', completed: true });
  expect(columnRole(item.id)).toBe('done');
  expect(app.ctx.repos.cardComments.listByCard(item.id).at(-1)).toMatchObject({
    kind: 'summary',
    body: 'Gesendet, Message-ID 42.',
  });

  const { prompt, options } = seen[0]!;
  expect(prompt).toContain('request_approval');
  expect(prompt).not.toContain('Git-Worktree');
  expect(options).toMatchObject({
    tools: [],
    allowedTools: ['mcp__werkbank'],
    permissionMode: 'dontAsk',
    settingSources: [],
    strictMcpConfig: true,
    maxBudgetUsd: 5,
  });
  expect(options.env!.ANTHROPIC_API_KEY).toBe(API_KEY);
  expect(options.env!.CLAUDE_CONFIG_DIR).toBe(join(box.root, 'agent-sdk'));
  expect(options.cwd).toContain(`card-${item.id}`);
  // Nothing was written into it, so the runner removed it after the run.
  expect(existsSync(options.cwd!)).toBe(false);
});

test('a rejected plan does not count as done', async () => {
  await start();
  script = async (call) => {
    if (seen.length > 1) return 'Abgelehnt, nichts gesendet.';
    await call('request_approval', { kind: 'plan', title: 'Mail senden', text: 'x' });
    return 'Warte auf die Freigabe.';
  };
  const item = await card();
  await run(item.id);
  await decide(item.id, 'rejected');
  await statusIs(item.id, 'cancelled');
  expect(runsOf(item.id)).toHaveLength(1);
  expect(columnRole(item.id), columnOf(item.id)).toBe('waiting');
});

test('a plan rejected with a note goes back to the agent and still is not done', async () => {
  await start();
  script = async (call) => {
    if (seen.length > 1) return 'Abgelehnt, nichts gesendet.';
    await call('request_approval', { kind: 'plan', title: 'Mail senden', text: 'x' });
    return 'Warte auf die Freigabe.';
  };
  const item = await card();
  await run(item.id);
  await decide(item.id, 'rejected', 'Nicht senden.');
  expect(seen[1]!.prompt).toContain('Abgelehnt: Mail senden');
  expect(columnRole(item.id), columnOf(item.id)).toBe('waiting');
});

test('an action that only says its tools are missing is not done', async () => {
  await start();
  script = async (call) => {
    await call('report_result', {
      summary: 'Die Werkzeuge fehlen.',
      completed: false,
      missing: 'Ein Werkzeug zum Senden von Mails.',
    });
    return 'Die Werkzeuge fehlen.';
  };
  const item = await card({ agent_config: { approval_level: 'none' } });
  await run(item.id);
  await statusIs(item.id, 'failed');
  expect(runsOf(item.id)[0]!.exit_reason).toBe('not_completed');
  expect(columnRole(item.id), columnOf(item.id)).toBe('waiting');
  expect(app.ctx.repos.cardComments.listByCard(item.id).at(-1)!.body).toContain(
    'Ein Werkzeug zum Senden von Mails.',
  );
  // The overview tells it apart from a crash and says what is open.
  const { cards } = (await app.inject({ url: '/api/workspace', cookies })).json();
  expect(cards.find((c: { id: string }) => c.id === item.id)).toMatchObject({
    unfinished: true,
    hint: 'Ein Werkzeug zum Senden von Mails.',
  });
});

test.each(['action', 'research'])('%s without a report is not done by itself', async (kind) => {
  await start();
  script = async () => 'Mir fehlen die Werkzeuge.';
  const item = await card({ kind, agent_config: { approval_level: 'none' } });
  await run(item.id);
  await statusIs(item.id, 'succeeded');
  expect(columnRole(item.id), columnOf(item.id)).toBe('waiting');
  expect(app.ctx.repos.cardComments.listByCard(item.id).at(-1)!.body).toContain('nicht bestätigt');
});

test('research without a repository may read the web, but not with every_step', async () => {
  await start();
  script = async (call) => {
    await call('report_result', { summary: 'Gefunden.', completed: true });
    return 'Gefunden.';
  };
  const open = await card({ kind: 'research' });
  await run(open.id);
  await statusIs(open.id, 'succeeded');
  expect(seen[0]!.options.tools).toEqual(['WebSearch', 'WebFetch']);
  expect(columnRole(open.id)).toBe('done');

  const strict = await card({ kind: 'research', agent_config: { approval_level: 'every_step' } });
  await run(strict.id);
  await statusIs(strict.id, 'succeeded');
  expect(seen[1]!.options.tools).toEqual([]);
});

test('a column trigger with every_step also takes the web from research', async () => {
  await start();
  script = async () => 'Gefunden.';
  const column = columns.find((c) => c.name === 'Bereit')!;
  await api('PATCH', `/api/columns/${column.id}`, {
    trigger: { on_enter: 'start_run', approval_level: 'every_step' },
  });
  const item = await card({
    kind: 'research',
    column_id: columns.find((c) => c.role === 'backlog')!.id,
  });
  await api('POST', `/api/cards/${item.id}/move`, { column_id: column.id });
  await statusIs(item.id, 'succeeded');
  expect(seen[0]!.options.tools).toEqual([]);
});

test('an executor that cannot restrict its tools does not run actions', async () => {
  await start([
    {
      id: 'fake',
      detect: async () => ({ installed: true, version: '1', authenticated: true }),
      models: async () => [],
      start: async () => {
        throw new Error('must not start');
      },
    },
  ]);
  const item = await card({ agent_config: { executor: 'fake' } });
  await run(item.id);
  await statusIs(item.id, 'failed');
});

test('without an API key agent-sdk does not start, so no other login is used', async () => {
  for (const { id } of app.ctx.connections.list('anthropic')) app.ctx.repos.connections.delete(id);
  await start();
  const item = await card({ agent_config: { executor: 'agent-sdk' } });
  await run(item.id);
  await statusIs(item.id, 'failed');
  expect(seen).toHaveLength(0);
});

test('the environment of agent-sdk carries the API key and no other credential', () => {
  const env = agentSdkEnv(
    {
      ANTHROPIC_API_KEY: API_KEY,
      ANTHROPIC_AUTH_TOKEN: 'x',
      CLAUDE_CODE_OAUTH_TOKEN: 'x',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CONFIG_DIR: '/home/someone/.claude',
    },
    '/data/agent-sdk',
  );
  expect(env.ANTHROPIC_API_KEY).toBe(API_KEY);
  expect(env.CLAUDE_CONFIG_DIR).toBe('/data/agent-sdk');
  expect(Object.keys(env)).not.toContain('ANTHROPIC_AUTH_TOKEN');
  expect(Object.keys(env)).not.toContain('CLAUDE_CODE_OAUTH_TOKEN');
  expect(Object.keys(env)).not.toContain('CLAUDE_CODE_USE_BEDROCK');
});
