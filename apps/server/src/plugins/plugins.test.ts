import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createGateway } from '@runlane/mcp-gateway';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { pluginRuntime } from './runtime.ts';

const template = fileURLToPath(new URL('../../../../plugins/_template', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'runlane-plugins-'));
let app: FastifyInstance;
let cookies: Record<string, string>;

beforeAll(async () => {
  app = await createTestApp({ RUNLANE_DATA: join(tmp, 'data') });
  cookies = await loginOwner(app);
});
afterAll(async () => {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });

function copyTemplate(name: string, patch: Record<string, unknown> = {}): string {
  const dir = join(tmp, name);
  cpSync(template, dir, { recursive: true, filter: (f) => !f.endsWith('node_modules') });
  const file = join(dir, 'runlane.plugin.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as object;
  writeFileSync(file, JSON.stringify({ ...manifest, id: name, ...patch }));
  return dir;
}

const enable = async (id: string, source: string, location: string) => {
  const { plugin } = (await call('POST', '/api/plugins/preview', { source, location })).json();
  return call('POST', `/api/plugins/${id}/enable`, {
    digest: plugin.digest,
    permissions: plugin.permissions,
  });
};

describe('plugin API', () => {
  test('needs a browser session', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/plugins' })).statusCode).toBe(401);
  });

  test('shows tools and permissions, installs disabled, enables only what was confirmed', async () => {
    const location = copyTemplate('demo', {
      permissions: ['network:example.org'],
      sync: undefined,
    });
    const origin = { source: 'local-path', location };
    // Other tests of this file may have left plugins behind.
    const installedIds = async () =>
      (await call('GET', '/api/plugins'))
        .json()
        .plugins.filter((p: { installed: boolean }) => p.installed)
        .map((p: { plugin_id: string }) => p.plugin_id);
    const before = await installedIds();

    const preview = (await call('POST', '/api/plugins/preview', origin)).json().plugin;
    expect(preview.tools).toEqual([
      expect.objectContaining({ id: 'demo.template.hello', effect: 'read' }),
      expect.objectContaining({ id: 'demo.template.publish', effect: 'external' }),
    ]);
    expect(preview.server.command).toBe('node ./src/mcp.ts');
    // Only the built-in plugins are offered; nothing is installed by a preview.
    expect(await installedIds()).toEqual(before);
    expect(before).not.toContain('demo');

    const installed = await call('POST', '/api/plugins', origin);
    expect(installed.json().plugin).toMatchObject({ enabled: false, plugin_id: 'demo' });
    expect((await call('POST', '/api/plugins', origin)).statusCode).toBe(409);
    expect((await call('GET', '/api/plugins/demo/ui/0')).statusCode).toBe(404);

    const wrong = await call('POST', '/api/plugins/demo/enable', {
      digest: preview.digest,
      permissions: [],
    });
    expect(wrong.json().error.code).toBe('plugins.confirmation_outdated');

    const enabled = await enable('demo', 'local-path', location);
    expect(enabled.json().plugin).toMatchObject({ enabled: true, problem: null });
    expect((await call('GET', '/api/plugins/demo/ui/0')).json().html).toContain('Hallo aus dem');

    // Any change of the manifest switches the plugin off until it is confirmed again.
    const file = join(location, 'runlane.plugin.json');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n`);
    const changed = (await call('GET', '/api/plugins'))
      .json()
      .plugins.find((p: { plugin_id: string }) => p.plugin_id === 'demo');
    expect(changed.problem.code).toBe('changed');
    expect((await call('GET', '/api/plugins/demo/ui/0')).statusCode).toBe(404);
    expect(pluginRuntime(app.ctx).forRun(run(['demo.template.hello'])).config).toBeNull();

    expect((await call('DELETE', '/api/plugins/demo')).statusCode).toBe(204);
    expect(readFileSync(file, 'utf8')).toContain('demo');
    const actions = app.ctx.repos.auditLog.listRecent(50).map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining(['plugin.installed', 'plugin.enabled', 'plugin.removed']),
    );
  });

  test('loads a git repository pinned to a commit', async () => {
    const repo = copyTemplate('from-git');
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], {
        cwd: repo,
        encoding: 'utf8',
      }).trim();
    git('init', '-q');
    // The template's dependencies are workspace packages; a foreign plugin ships none here.
    rmSync(join(repo, 'package.json'));
    git('add', '.');
    git('commit', '-qm', 'plugin');
    const location = `${pathToFileURL(repo).href}#${git('rev-parse', 'HEAD')}`;

    const unpinned = await call('POST', '/api/plugins', {
      source: 'git',
      location: pathToFileURL(repo).href,
    });
    expect(unpinned.json().error.code).toBe('plugins.invalid_location');
    const installed = await call('POST', '/api/plugins', { source: 'git', location });
    expect(installed.statusCode).toBe(201);
    expect((await call('DELETE', '/api/plugins/from-git')).statusCode).toBe(204);
  });

  test('rejects an npm package without exact version', async () => {
    const response = await call('POST', '/api/plugins/preview', {
      source: 'npm',
      location: 'some-plugin@latest',
    });
    expect(response.json().error.code).toBe('plugins.invalid_location');
  });
});

const run = (tools: string[]) => ({
  runId: '01J0000000000000000000000A',
  cardId: null,
  tools,
  approvalLevel: 'external' as const,
});

describe('plugins of a run', () => {
  test('nothing released, nothing configured', () => {
    expect(pluginRuntime(app.ctx).forRun(run([]))).toEqual({
      config: null,
      secretive: false,
      skipped: [],
      skippedTexts: [],
    });
  });

  test('Discord credentials remain server-only even if a plugin requests them', async () => {
    const location = copyTemplate('discord-scope', {
      connections: [{ type: 'discord' }],
      mcp: {
        command: 'node',
        args: ['./src/mcp.ts'],
        env: { TOKEN: '${connection.discord.secret}' },
      },
    });
    await call('POST', '/api/plugins', { source: 'local-path', location });
    await enable('discord-scope', 'local-path', location);
    const result = pluginRuntime(app.ctx).forRun(run(['discord-scope.template.hello']));
    expect(result.config).toBeNull();
    expect(result.skipped[0]).toContain('nur für Runlane freigegeben');
  });

  test('a missing connection skips the plugin with a reason', async () => {
    const location = copyTemplate('needs-token', {
      connections: [{ type: 'example' }],
      mcp: {
        command: 'node',
        args: ['./src/mcp.ts'],
        env: { TOKEN: '${connection.example.secret}' },
      },
    });
    await call('POST', '/api/plugins', { source: 'local-path', location });
    await enable('needs-token', 'local-path', location);
    const tools = ['needs-token.template.hello'];
    expect(pluginRuntime(app.ctx).forRun(run(tools)).skipped[0]).toContain('Verbindung');

    app.ctx.connections.create(
      { type: 'example', name: 'Test', config: {}, secret: 'plugin-secret-value' },
      'system',
    );
    const result = pluginRuntime(app.ctx).forRun(run(tools));
    expect(result.secretive).toBe(true);
    expect(result.config!.plugins[0]!.server).toMatchObject({
      env: { TOKEN: 'plugin-secret-value' },
    });
  });

  test('the config starts a working gateway with the released tool', async () => {
    await call('POST', '/api/plugins', { source: 'local-path', location: template });
    await enable('template', 'local-path', template);
    const { config } = pluginRuntime(app.ctx).forRun(run(['template.hello']));
    const gateway = await createGateway({ config: config! });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await gateway.server().connect(serverSide);
    const client = new Client({ name: 'agent', version: '1' });
    await client.connect(clientSide);
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['template_hello']);
    } finally {
      await client.close();
      await gateway.close();
    }
  });
});
