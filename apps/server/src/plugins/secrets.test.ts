/**
 * AP 6.7a: what an agent can reach of a plugin secret. The run goes through the run service, the
 * embedded runner and a stand-in agent; the plugin server is a real child process.
 */
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { AsyncQueue } from '@werkbank/runner-core/async-queue';
import {
  createPublishStep,
  type Executor,
  type RunContext,
  type RunnerAgent,
} from '@werkbank/runner-core';
import { createSandbox, type Sandbox } from '@werkbank/runner-core/testing/git';
import type { Card, Column, Run, RunEventData } from '@werkbank/shared';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { startEmbeddedRunner } from '../runners/embedded.ts';
import { runService } from '../runs/service.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { pluginHost } from './host.ts';

const SECRET = 'plugin-secret-7f3a9c1e5b';

interface Seen {
  ctx: RunContext;
  /** Everything the agent can read without a shell or beyond its own directories. */
  visible: string;
  servers: Record<string, { url: string; headers: Record<string, string> }>;
  answers: string[];
}

let box: Sandbox;
let app: FastifyInstance;
let cookies: Record<string, string>;
let runner: RunnerAgent;
let columns: Column[];
let seen: Seen[];
let during: (entry: Seen) => Promise<void>;

/** The plugin tool says how long its token is: it arrived, but the agent never sees it. */
async function probe(entry: Seen): Promise<void> {
  const { url, headers } = entry.servers['werkbank-plugins']!;
  const client = new Client({ name: 'agent', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  const result = await client.callTool({ name: 'vault_probe', arguments: {} });
  entry.answers.push((result.content as { text: string }[])[0]!.text);
  await client.close();
}

const readAll = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile())
    .map((item) => readFileSync(join(item.parentPath, item.name), 'utf8'))
    .join('\n');

function agent(id: string): Executor {
  return {
    id,
    // Action cards work without a repository and need an executor that can restrict tools.
    restrictsTools: id === 'fake',
    detect: async () => ({ installed: true, version: '1', authenticated: true }),
    models: async () => [],
    async start(ctx) {
      const events = new AsyncQueue<RunEventData>();
      const file = ctx.mcpConfigPath!;
      const entry: Seen = {
        ctx,
        visible: [
          readFileSync(file, 'utf8'),
          readAll(dirname(file)),
          readAll(ctx.workdir),
          JSON.stringify(ctx.env),
          JSON.stringify(process.env),
          ctx.prompt,
        ].join('\n'),
        servers: JSON.parse(readFileSync(file, 'utf8')).mcpServers,
        answers: [],
      };
      seen.push(entry);
      const done = (async () => {
        await during(entry);
        writeFileSync(join(ctx.workdir, 'work.txt'), 'x');
        return {
          status: 'succeeded' as const,
          exit_reason: null,
          result: { summary: 'ok' },
          usage: null,
          session_ref: null,
        };
      })().finally(() => events.end());
      done.catch(() => {});
      return { events, sendInput: async () => {}, cancel: async () => {}, wait: () => done };
    },
  };
}

async function api(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

function pluginFolder(): string {
  const dir = join(box.root, 'vault-plugin');
  mkdirSync(dir);
  symlinkSync(
    fileURLToPath(new URL('../../node_modules', import.meta.url)),
    join(dir, 'node_modules'),
  );
  writeFileSync(
    join(dir, 'server.mjs'),
    `import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
const server = new McpServer({ name: 'vault', version: '1' });
server.registerTool('probe', {}, () => ({
  content: [{ type: 'text', text: 'length ' + process.env.TOKEN?.length }],
}));
serveStdio(() => server);
`,
  );
  writeFileSync(
    join(dir, 'werkbank.plugin.json'),
    JSON.stringify({
      id: 'vault',
      name: 'Vault',
      version: '1.0.0',
      werkbank: '>=1.0',
      connections: [{ type: 'example' }],
      mcp: {
        command: 'node',
        args: ['./server.mjs'],
        env: { TOKEN: '${connection.example.secret}' },
      },
      tools: { probe: { effect: 'read' } },
    }),
  );
  return dir;
}

beforeEach(async () => {
  box = createSandbox();
  seen = [];
  during = probe;
  app = await createTestApp({ WERKBANK_DATA: join(box.root, 'server') });
  await app.listen({ port: 0, host: '127.0.0.1' });
  cookies = await loginOwner(app);
  columns = (await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' })).columns;
  await api('POST', '/api/projects/demo/repos', {
    provider: 'local',
    name: 'demo',
    local_path: box.remote,
  });
  const origin = { source: 'local-path', location: pluginFolder() };
  app.ctx.connections.create(
    { type: 'example', name: 'Test', config: {}, secret: SECRET },
    'system',
  );
  const { plugin } = await api('POST', '/api/plugins/preview', origin);
  await api('POST', '/api/plugins', origin);
  await api('POST', '/api/plugins/vault/enable', {
    digest: plugin.digest,
    permissions: plugin.permissions,
  });
  runner = await startEmbeddedRunner(app, {
    executors: [agent('fake'), agent('other')],
    log: () => {},
    heartbeatMs: 30,
    afterRun: createPublishStep(),
  });
});

afterEach(async () => {
  await runner.stop();
  await app.close();
  box.remove();
});

async function start(patch: object = {}): Promise<Card> {
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: columns.find((c) => c.name === 'Bereit')!.id,
    title: 'Aufgabe',
    body: 'Tu was.',
    agent_config: { executor: 'fake', tools: ['vault.probe'] },
    ...patch,
  });
  await api('POST', `/api/cards/${card.id}/runs`, {});
  return card;
}

const runOf = (card: Card) => app.ctx.repos.runs.listByCard(card.id)[0]!;
const ended = (card: Card, status: Run['status'], timeout = 10_000) =>
  expect.poll(() => runOf(card)?.status, { timeout, interval: 20 }).toBe(status);

describe('plugin secrets and the agent', () => {
  test('nothing the agent gets holds the secret, the plugin server does', async () => {
    const card = await start();
    await ended(card, 'succeeded');
    const [entry] = seen;
    expect(entry!.answers).toEqual([`length ${SECRET.length}`]);
    expect(entry!.visible).not.toContain(SECRET);
    expect(entry!.visible).not.toContain(Buffer.from(SECRET).toString('base64'));
    // Only an address and the run token: no command, no environment, no encoded configuration.
    for (const server of Object.values(entry!.servers)) {
      expect(Object.keys(server).sort()).toEqual(['headers', 'timeout', 'type', 'url']);
    }
    // The call log and the run's events are free of it too.
    expect(readAll(join(box.root, 'server', 'logs'))).not.toContain(SECRET);
    expect(JSON.stringify(runService(app.ctx).events(runOf(card).id))).not.toContain(SECRET);
    // The gateway ends with the run.
    const { url, headers } = entry!.servers['werkbank-plugins']!;
    expect((await fetch(url, { method: 'POST', headers })).status).toBe(401);
  });

  test('such a run has no shell, and no code it wrote is run for it', async () => {
    const { id } = app.ctx.repos.projects.findBySlug('demo')!;
    await api('PATCH', `/api/projects/${id}`, { defaults: { test_command: 'true' } });
    const card = await start();
    await ended(card, 'succeeded');
    expect(seen[0]!.ctx.restrict).toBe('no_shell');
    expect(runOf(card).result?.tests).toBeUndefined();
    expect(runOf(card).result?.open_points?.[0]).toContain('keine Shell');
  });

  test.each(['action', 'research'])('%s cards never get a shell', async (kind) => {
    during = async () => {};
    const card = await start({ kind, agent_config: { executor: 'fake' } });
    await ended(card, 'succeeded');
    expect(seen[0]!.ctx.restrict).toBe('no_shell');
  });

  test.each(['research', 'action'])('rejects incompatible %s before dispatch', async (kind) => {
    const card = await start({ kind, agent_config: { executor: 'other' } });
    await ended(card, 'failed');
    expect(runOf(card).exit_reason).toBe('shell_lock_unsupported');
    expect(seen).toEqual([]);
  });

  test('a code card without plugin secrets keeps its shell', async () => {
    during = async () => {};
    const card = await start({ agent_config: { executor: 'fake' } });
    await ended(card, 'succeeded');
    expect(seen[0]!.ctx.restrict).toBeUndefined();
  });

  test('an executor that cannot lose its shell does not get the secrets', async () => {
    const card = await start({ agent_config: { executor: 'other', tools: ['vault.probe'] } });
    await ended(card, 'failed');
    expect(runOf(card).exit_reason).toBe('shell_lock_unsupported');
    expect(seen).toEqual([]);
  });

  test('the assignment of a remote runner carries no secret', async () => {
    await runner.stop();
    const card = await start();
    const { apiTokens, runners } = app.ctx.repos;
    const token = apiTokens.create({
      name: 'Test Linux',
      project_id: card.project_id,
      hash: hashToken(randomToken()),
      scopes: ['runner'],
      expires_at: null,
    });
    const remote = runners.create({
      name: 'Remote test runner',
      kind: 'remote',
      token_id: token.id,
      capabilities: {
        executors: ['fake'],
        os: 'linux',
        tools: [],
        labels: [],
        execution: { revision: 1, isolation: 'none', no_shell: ['fake'] },
      },
      limits: { max_parallel: 1, resources: {} },
    });
    const assignment = await runService(app.ctx).claim(remote);
    expect(assignment?.card.id).toBe(card.id);
    expect(JSON.stringify(assignment)).not.toContain(SECRET);
  });

  test('a restarted server builds the gateway again from the job of the run', async () => {
    during = async (entry) => {
      await probe(entry);
      await pluginHost(app.ctx).closeAll();
      const current = app.ctx.repos.runs.get(entry.ctx.runId)!;
      expect(runService(app.ctx).pluginConfig(current)?.tools).toEqual(['vault.probe']);
      await probe(entry);
    };
    const card = await start();
    await ended(card, 'succeeded', 25_000);
    expect(seen[0]!.answers).toHaveLength(2);
    expect(seen[0]!.answers[1]).toBe(`length ${SECRET.length}`);
  }, 30_000);
});
