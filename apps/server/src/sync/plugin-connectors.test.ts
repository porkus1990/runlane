/** SY-9: connectors in plugins: bridge, registry, isolation and limits. Uses a real plugin process per call. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  SyncError,
  createFakeConnector,
  createFakeSystem,
  fakeConnectorFactory,
} from '@runlane/sync-sdk';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { PluginBridgeError, hostAllowed } from './plugin-bridge.ts';
import { syncRegistry } from './registry.ts';
import type { ConnectorContext } from '@runlane/sync-sdk';

const tmp = mkdtempSync(join(tmpdir(), 'runlane-sync-plugin-'));
let app: FastifyInstance;
let cookies: Record<string, string>;
const saved = { ...process.env };

/** Connector of the test plugin; `config.mode` picks the behaviour. */
const SERVER = `import { servePlugin, defineConnector, SyncError } from '@runlane/plugin-sdk';
const factory = defineConnector({
  configSchema: {},
  create(config) {
    if (config && config.bad) throw new SyncError('invalid_config', 'bad config');
    const mode = (config && config.mode) || 'ok';
    const empty = { items: [], nextCursor: null, truncated: false };
    return {
      describe: () => ({
        name: 'probe', version: '1.0.0', title: 'Probe',
        capabilities: ['pull', 'push', 'comments', 'webhook'],
        configJsonSchema: { type: 'object' }, fields: [],
      }),
      async listBoards(input, ctx) {
        let response;
        try { response = await ctx.fetch(config.url || 'https://api.example.test/boards', { signal: ctx.signal, headers: { authorization: 'Bearer ' + ctx.credentials.token } }); }
        catch { throw new SyncError('permanent', 'fetch refused'); }
        const text = await response.text();
        return { boards: [{ boardId: 'b1', name: response.status + ':' + text, updatedAt: '2026-01-01T00:00:00.000Z' }], nextCursor: null, truncated: false };
      },
      async pull(input, ctx) {
        if (mode === 'env') return { ...empty, items: [{ externalId: 'e', version: '1', updatedAt: '2026-01-01T00:00:00.000Z', fields: { env: JSON.stringify(process.env), token: String(ctx.credentials.token) } }] };
        if (mode === 'invalid') return { items: [{ externalId: 'a' }], nextCursor: null, truncated: false };
        if (mode === 'extra') return { ...empty, surprise: true };
        if (mode === 'huge') return { ...empty, items: [0, 1, 2].map((i) => ({ externalId: 'h' + i, version: '1', updatedAt: '2026-01-01T00:00:00.000Z', fields: { t: 'x'.repeat(30000) } })) };
        if (mode === 'hang') await new Promise(() => {});
        if (mode === 'leak') throw new SyncError('unauthorized', 'bad ' + ctx.credentials.token);
        if (mode === 'crash') throw new Error('internal secret text');
        if (mode === 'loop') { for (;;) await ctx.fetch('https://api.example.test/x'); }
        return empty;
      },
      async push(input) { return input.changes.map((c) => ({ status: 'applied', idempotencyKey: c.idempotencyKey, externalId: 'x', version: '1' })); },
      async addComment() { return { commentId: 'c1' }; },
      async verifyWebhook(request) { return { valid: request.headers['x-sig'] === 'ok' }; },
    };
  },
});
servePlugin({ name: 'probe', version: '1.0.0', tools: [], connectors: { probe: factory } });
`;

const manifest = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  version: '1.0.0',
  runlane: '>=1.0',
  mcp: { command: 'node', args: ['./server.mjs'], env: { ALLOWED_BY_MANIFEST: 'yes' } },
  permissions: ['sync', 'network:api.example.test'],
  sync: {
    connectors: [
      { name: 'probe', version: '1.0.0', capabilities: ['pull', 'push', 'comments', 'webhook'] },
    ],
  },
  ...extra,
});

function plugin(id: string, extra: Record<string, unknown> = {}, server = SERVER): string {
  const dir = join(tmp, id);
  mkdirSync(dir);
  symlinkSync(
    fileURLToPath(new URL('../../node_modules', import.meta.url)),
    join(dir, 'node_modules'),
  );
  writeFileSync(join(dir, 'server.mjs'), server);
  writeFileSync(join(dir, 'runlane.plugin.json'), JSON.stringify(manifest(id, extra)));
  return dir;
}

const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
  app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });

async function install(id: string, dir = plugin(id)) {
  const origin = { source: 'local-path', location: dir };
  const { plugin: preview } = (await call('POST', '/api/plugins/preview', origin)).json();
  expect((await call('POST', '/api/plugins', origin)).statusCode).toBe(201);
  const enable = () =>
    call('POST', `/api/plugins/${id}/enable`, {
      digest: preview.digest,
      permissions: preview.permissions,
      code_digest: preview.code_digest,
    });
  return { dir, preview, enable };
}

const seen: string[] = [];
const stubFetch: typeof fetch = (input) => {
  seen.push(String(input instanceof Request ? input.url : input));
  return Promise.resolve(new Response('pong', { status: 200 }));
};
const context = (overrides: Partial<ConnectorContext> = {}): ConnectorContext => ({
  fetch: stubFetch,
  credentials: { token: 'plugin-call-token-1234' },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: () => new Date('2026-06-01T00:00:00.000Z'),
  signal: new AbortController().signal,
  ...overrides,
});

const connector = async (key: string, config: unknown = {}, options?: { timeoutMs?: number }) => {
  const entry = syncRegistry(app.ctx).get(key);
  if (!entry) throw new Error(`not registered: ${key}`);
  return entry.create(config, options);
};
const pullWith = async (mode: string, ctx = context(), options?: { timeoutMs?: number }) =>
  (await connector('probe-plugin.probe', { mode }, options)).pull(
    { boardId: 'b1', cursor: null, since: null },
    ctx,
  );
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as SyncError;
  }
  throw new Error('expected an error');
};

beforeAll(async () => {
  process.env['RUNLANE_MASTER_KEY'] = 'server-only-key-value';
  process.env['SOME_API_TOKEN'] = 'server-only-token';
  process.env['HTTPS_PROXY'] = 'http://user:pass@proxy.example:3128';
  app = await createTestApp({ RUNLANE_DATA: join(tmp, 'data') });
  cookies = await loginOwner(app);
  // 30 KB items: three of them are over this limit, an ordinary page is not.
  syncRegistry(app.ctx, { bridge: { limits: { maxResultBytes: 60_000 } } });
  const { enable } = await install('probe-plugin');
  expect((await enable()).statusCode).toBe(200);
});
afterAll(async () => {
  await app.close();
  process.env = saved;
  rmSync(tmp, { recursive: true, force: true });
});

describe('registry', () => {
  test('lists built-in and plugin connectors together; the fake is registered only here', () => {
    const registry = syncRegistry(app.ctx);
    const listed = () =>
      registry
        .list()
        .map((e) => `${e.origin}:${e.key}`)
        .filter((key) => key !== 'builtin:git-files' && key !== 'builtin:git-issues'); // registered by builtin-connectors.ts
    // Other tests install plugins of their own, so compare against what is there now.
    const before = listed();
    expect(before).toContain('plugin:probe-plugin.probe');
    expect(before).not.toContain('builtin:fake');
    registry.registerBuiltin(fakeConnectorFactory(createFakeSystem()));
    expect(listed()).toEqual(['builtin:fake', ...before]);
    expect(registry.get('probe-plugin.probe')?.capabilities).toContain('webhook');
    expect(() => registry.registerBuiltin(fakeConnectorFactory(createFakeSystem()))).toThrow(
      /already/,
    );
    registry.unregisterBuiltin('fake');
    expect(listed()).toEqual(before);
  });

  test('a plugin without the capability sync is never listed or called', async () => {
    const dir = plugin('plain', { sync: undefined, permissions: [] });
    const { enable } = await install('plain', dir);
    expect((await enable()).statusCode).toBe(200);
    const keys = syncRegistry(app.ctx)
      .list()
      .map((e) => e.key);
    expect(keys.some((k) => k.startsWith('plain.'))).toBe(false);
    expect(syncRegistry(app.ctx).get('plain.probe')).toBeUndefined();
  });

  test('a disabled plugin is not listed', async () => {
    const { enable } = await install('later');
    expect(syncRegistry(app.ctx).get('later.probe')).toBeUndefined();
    expect((await enable()).statusCode).toBe(200);
    expect(syncRegistry(app.ctx).get('later.probe')).toBeDefined();
    await call('POST', '/api/plugins/later/disable');
    expect(syncRegistry(app.ctx).get('later.probe')).toBeUndefined();
  });

  test('a manifest that gains a connector needs the owner to confirm again', async () => {
    const { dir, enable } = await install('grow');
    expect((await enable()).statusCode).toBe(200);
    expect(syncRegistry(app.ctx).get('grow.probe')).toBeDefined();
    const extra = { name: 'second', version: '1.0.0', capabilities: ['pull'] };
    const file = join(dir, 'runlane.plugin.json');
    const changed = manifest('grow');
    changed.sync.connectors.push(extra as never);
    writeFileSync(file, JSON.stringify(changed));
    const view = (await call('GET', '/api/plugins'))
      .json()
      .plugins.find((p: { plugin_id: string }) => p.plugin_id === 'grow');
    expect(view.problem.code).toBe('changed');
    expect(syncRegistry(app.ctx).get('grow.probe')).toBeUndefined();
    expect(syncRegistry(app.ctx).get('grow.second')).toBeUndefined();
  });

  test('the manifest checks: sync needs the permission, a command server and pull', async () => {
    const preview = (extra: Record<string, unknown>, name: string) =>
      call('POST', '/api/plugins/preview', { source: 'local-path', location: plugin(name, extra) });
    const noPermission = await preview({ permissions: [] }, 'bad1');
    expect(noPermission.statusCode).toBe(422);
    expect(JSON.stringify(noPermission.json())).toContain('sync');
    const noPull = await preview(
      { sync: { connectors: [{ name: 'probe', version: '1.0.0', capabilities: ['push'] }] } },
      'bad2',
    );
    expect(noPull.statusCode).toBe(422);
    const orphan = await preview({ sync: undefined }, 'bad3');
    expect(orphan.statusCode).toBe(422);
  });
});

describe('bridge', () => {
  test('all six methods work and the HTTP request is run by the server fetcher', async () => {
    seen.length = 0;
    const c = await connector('probe-plugin.probe');
    expect(c.describe().name).toBe('probe');
    const boards = await c.listBoards({ cursor: null }, context());
    expect(boards.boards[0]?.name).toBe('200:pong');
    expect(seen).toEqual(['https://api.example.test/boards']);
    expect((await c.pull({ boardId: 'b1', cursor: null, since: null }, context())).items).toEqual(
      [],
    );
    const change = {
      idempotencyKey: 'k1',
      op: 'create' as const,
      externalId: null,
      baseVersion: null,
      fields: { title: 'A' },
    };
    expect(await c.push!({ boardId: 'b1', changes: [change] }, context())).toEqual([
      { status: 'applied', idempotencyKey: 'k1', externalId: 'x', version: '1' },
    ]);
    expect(
      await c.addComment!(
        { boardId: 'b1', externalId: 'x', idempotencyKey: 'c', body: 'hi' },
        context(),
      ),
    ).toEqual({ commentId: 'c1' });
    expect(await c.verifyWebhook!({ headers: { 'x-sig': 'ok' }, body: '{}' }, context())).toEqual({
      valid: true,
    });
    expect(await c.verifyWebhook!({ headers: { 'x-sig': 'no' }, body: '{}' }, context())).toEqual({
      valid: false,
    });
    // Every call starts a process of its own, which takes a while on a busy machine.
  }, 20_000);

  test('an invalid configuration surfaces as invalid_config', async () => {
    const error = await failure(connector('probe-plugin.probe', { bad: true }));
    expect(error).toBeInstanceOf(SyncError);
    expect(error.kind).toBe('invalid_config');
  });

  test('requests to hosts the owner did not confirm are refused, and the plugin sees only a failure', async () => {
    seen.length = 0;
    const c = await connector('probe-plugin.probe', { url: 'https://evil.example.test/boards' });
    const error = await failure(c.listBoards({ cursor: null }, context()));
    expect(error.message).toBe('fetch refused');
    expect(seen).toEqual([]);
  });

  test('host patterns of the network permission', () => {
    expect(hostAllowed('api.example.test', ['network:api.example.test'])).toBe(true);
    expect(hostAllowed('x.example.test', ['network:api.example.test'])).toBe(false);
    expect(hostAllowed('x.example.test', ['network:*.example.test'])).toBe(true);
    expect(hostAllowed('example.test', ['network:*.example.test'])).toBe(false);
    expect(hostAllowed('any.test', ['network:*'])).toBe(true);
    expect(hostAllowed('any.test', ['sync'])).toBe(false);
  });

  test('credentials are valid for one call only', async () => {
    const first = await pullWith('env');
    expect(first.items[0]?.fields['token']).toBe('plugin-call-token-1234');
    const second = await pullWith('env', context({ credentials: {} }));
    expect(second.items[0]?.fields['token']).toBe('undefined');
  });

  test('the plugin sees no server environment variable', async () => {
    const page = await pullWith('env');
    const env = JSON.parse(String(page.items[0]!.fields['env'])) as Record<string, string>;
    const text = JSON.stringify(env);
    for (const secret of ['server-only', 'proxy.example']) expect(text).not.toContain(secret);
    expect(
      Object.keys(env).filter((k) => /^(RUNLANE|WERKBANK)_|TOKEN|KEY|SECRET|PROXY/i.test(k)),
    ).toEqual([]);
    expect(env['ALLOWED_BY_MANIFEST']).toBe('yes');
    expect(env['HOME']).toBe(join(tmp, 'data', 'plugins', 'probe-plugin', 'work'));
  });

  test('an answer outside the schema is dropped with a fixed error code', async () => {
    for (const mode of ['invalid', 'extra']) {
      const error = await failure(pullWith(mode));
      expect(error).toBeInstanceOf(PluginBridgeError);
      expect((error as PluginBridgeError).code).toBe('plugin_response_invalid');
      expect(error.kind).toBe('permanent');
    }
  });

  test('an answer over the size limit is dropped with a fixed error code', async () => {
    const error = await failure(pullWith('huge'));
    expect((error as PluginBridgeError).code).toBe('plugin_response_too_large');
  });

  test('the time limit ends a call that never answers', async () => {
    const error = await failure(pullWith('hang', context(), { timeoutMs: 400 }));
    expect((error as PluginBridgeError).code).toBe('plugin_timeout');
    expect(error.retryable).toBe(true);
  });

  test('an abort of the caller ends the call', async () => {
    const controller = new AbortController();
    const settled = failure(pullWith('hang', context({ signal: controller.signal })));
    // The abort may come before or after the process started; both end the call.
    setTimeout(() => controller.abort(), 150);
    const error = await settled;
    expect(error).toBeInstanceOf(SyncError);
    expect(error.kind).toBe('transient');
    expect(error).not.toBeInstanceOf(PluginBridgeError);
  });

  test('a connector that fetches without end hits the request limit', async () => {
    const registry = syncRegistry(app.ctx);
    expect(registry.get('probe-plugin.probe')).toBeDefined();
    const error = await failure(
      pullWith('loop', context({ fetch: () => Promise.resolve(new Response('x')) })),
    );
    expect((error as PluginBridgeError).code).toBe('plugin_fetch_limit');
  });

  test('errors of the plugin keep their class, secrets are scrubbed, other errors become a fixed text', async () => {
    const leaked = await failure(pullWith('leak'));
    expect(leaked.kind).toBe('unauthorized');
    expect(leaked.message).not.toContain('plugin-call-token-1234');
    const crashed = await failure(pullWith('crash'));
    expect(crashed.kind).toBe('permanent');
    expect(crashed.message).not.toContain('internal secret text');
  });

  test('the built-in fake connector still works through the same registry type', async () => {
    const registry = syncRegistry(app.ctx);
    registry.registerBuiltin(fakeConnectorFactory(createFakeSystem()));
    expect(registry.get('fake')?.origin).toBe('builtin');
    registry.unregisterBuiltin('fake');
    expect(createFakeConnector(createFakeSystem()).describe().name).toBe('fake');
  });
});

describe('template plugin', () => {
  test('the shipped example is listed and talks to its (fictional) service through the server fetcher', async () => {
    const dir = fileURLToPath(new URL('../../../../plugins/_template', import.meta.url));
    const { enable } = await install('template', dir);
    expect((await enable()).statusCode).toBe(200);
    const entry = syncRegistry(app.ctx).get('template.example-board');
    expect(entry?.origin).toBe('plugin');
    expect(entry?.capabilities).toEqual(['pull', 'push', 'comments']);
    const requests: string[] = [];
    const service: typeof fetch = (input, init) => {
      requests.push(`${init?.method} ${String(input)}`);
      const page = {
        boards: [{ boardId: 'b1', name: 'Roadmap', updatedAt: '2026-01-01T00:00:00.000Z' }],
        nextCursor: null,
        truncated: false,
      };
      return Promise.resolve(Response.json(page));
    };
    const c = await entry!.create({});
    expect(c.describe().name).toBe('example-board');
    const page = await c.listBoards({ cursor: null }, context({ fetch: service }));
    expect(page.boards.map((b) => b.name)).toEqual(['Roadmap']);
    expect(requests).toEqual(['GET https://boards.example.invalid/api/boards?limit=50']);
  });
});
