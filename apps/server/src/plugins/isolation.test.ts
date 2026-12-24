/** HS-11a: clean plugin environment, code checksum, source allowlist (DECISIONS E-06). */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createGateway } from '@runlane/mcp-gateway';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { treeDigest } from './integrity.ts';
import { pluginRuntime } from './runtime.ts';
import { sourceAllowed } from './source-policy.ts';

const tmp = mkdtempSync(join(tmpdir(), 'runlane-isolation-'));
let app: FastifyInstance;
let cookies: Record<string, string>;
const saved = { ...process.env };

beforeAll(async () => {
  process.env['RUNLANE_MASTER_KEY'] = 'server-only-key-value';
  process.env['RUNLANE_ANY_SECRET'] = 'server-only-secret';
  process.env['WERKBANK_LEGACY'] = 'server-only-legacy';
  process.env['SOME_API_TOKEN'] = 'server-only-token';
  process.env['HTTPS_PROXY'] = 'http://user:pass@proxy.example:3128';
  app = await createTestApp({ RUNLANE_DATA: join(tmp, 'data') });
  cookies = await loginOwner(app);
});
afterAll(async () => {
  await app.close();
  process.env = saved;
  rmSync(tmp, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
  app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });

function plugin(name: string): string {
  const dir = join(tmp, name);
  mkdirSync(dir);
  symlinkSync(
    fileURLToPath(new URL('../../node_modules', import.meta.url)),
    join(dir, 'node_modules'),
  );
  writeFileSync(
    join(dir, 'server.mjs'),
    `import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
const server = new McpServer({ name: 'probe', version: '1' });
server.registerTool('env', {}, () => ({
  content: [{ type: 'text', text: JSON.stringify(process.env) }],
}));
serveStdio(() => server);
`,
  );
  writeFileSync(
    join(dir, 'runlane.plugin.json'),
    JSON.stringify({
      id: name,
      name,
      version: '1.0.0',
      runlane: '>=1.0',
      mcp: { command: 'node', args: ['./server.mjs'], env: { ALLOWED_BY_MANIFEST: 'yes' } },
      tools: { env: { effect: 'read' } },
      permissions: ['network:example.org'],
    }),
  );
  return dir;
}

async function install(name: string, location = plugin(name)) {
  const origin = { source: 'local-path', location };
  const { plugin: preview } = (await call('POST', '/api/plugins/preview', origin)).json();
  expect((await call('POST', '/api/plugins', origin)).statusCode).toBe(201);
  const enable = () =>
    call('POST', `/api/plugins/${name}/enable`, {
      digest: preview.digest,
      permissions: preview.permissions,
    });
  return { location, preview, enable };
}

const request = (id: string) => ({
  runId: '01J0000000000000000000000B',
  cardId: null,
  tools: [`${id}.env`],
  approvalLevel: 'external' as const,
});

async function readEnv(id: string): Promise<Record<string, string>> {
  const { config } = pluginRuntime(app.ctx).forRun(request(id));
  if (!config) throw new Error('not started');
  const gateway = await createGateway({ config });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await gateway.server().connect(serverSide);
  const client = new Client({ name: 'agent', version: '1' });
  await client.connect(clientSide);
  try {
    const result = await client.callTool({ name: `${id}_env`, arguments: {} });
    return JSON.parse((result.content as { text: string }[])[0]!.text);
  } finally {
    await client.close();
    await gateway.close();
  }
}

describe('plugin environment', () => {
  test('a plugin sees no server variable, only the allowlist and its own folder', async () => {
    const { enable } = await install('envprobe');
    expect((await enable()).statusCode).toBe(200);
    const env = await readEnv('envprobe');
    const text = JSON.stringify(env);
    for (const secret of ['server-only', 'proxy.example']) expect(text).not.toContain(secret);
    expect(
      Object.keys(env).filter((k) => /^(RUNLANE|WERKBANK)_|TOKEN|KEY|SECRET|PROXY/i.test(k)),
    ).toEqual([]);
    expect(env['ALLOWED_BY_MANIFEST']).toBe('yes');
    const work = join(tmp, 'data', 'plugins', 'envprobe', 'work');
    expect(env['HOME']).toBe(work);
    expect(env['TMPDIR']).toBe(work);
    expect(statSync(work).mode & 0o777).toBe(0o700);
    // Whatever else is there comes from the short list (the transport adds a few login variables).
    const known = new Set([
      'PATH',
      'LANG',
      'LC_ALL',
      'LC_CTYPE',
      'TZ',
      'NODE_ENV',
      'NODE_NO_WARNINGS',
      'SystemRoot',
      'PATHEXT',
      'HOME',
      'USERPROFILE',
      'TMPDIR',
      'TMP',
      'TEMP',
      'ALLOWED_BY_MANIFEST',
      'LOGNAME',
      'SHELL',
      'TERM',
      'USER',
      'PWD',
      'SHLVL',
      '_',
    ]);
    expect(Object.keys(env).filter((k) => !known.has(k))).toEqual([]);
  });
});

describe('code checksum', () => {
  test('changed code of a local plugin stops it until the owner confirms again', async () => {
    const { location, enable } = await install('tamper');
    expect((await enable()).statusCode).toBe(200);
    expect(pluginRuntime(app.ctx).forRun(request('tamper')).config).not.toBeNull();

    writeFileSync(
      join(location, 'server.mjs'),
      `${readFileSync(join(location, 'server.mjs'), 'utf8')}\n// edit\n`,
    );
    const view = (await call('GET', '/api/plugins'))
      .json()
      .plugins.find((p: { plugin_id: string }) => p.plugin_id === 'tamper');
    expect(view.problem.code).toBe('code_changed');
    expect(pluginRuntime(app.ctx).forRun(request('tamper')).config).toBeNull();
    expect(
      app.ctx.repos.auditLog.listRecent(100).filter((e) => e.action === 'plugin.changed'),
    ).toHaveLength(1);

    // Confirming the new state starts it again.
    const { plugin: now } = (
      await call('POST', '/api/plugins/preview', { source: 'local-path', location })
    ).json();
    const confirmed = await call('POST', '/api/plugins/tamper/enable', {
      digest: now.digest,
      permissions: now.permissions,
      code_digest: now.code_digest,
    });
    expect(confirmed.json().plugin.problem).toBeNull();
    expect(pluginRuntime(app.ctx).forRun(request('tamper')).config).not.toBeNull();
  });

  test('a stale code checksum in the confirmation is refused', async () => {
    const { preview } = await install('stale');
    const response = await call('POST', '/api/plugins/stale/enable', {
      digest: preview.digest,
      permissions: preview.permissions,
      code_digest: 'sha256:' + '0'.repeat(64),
    });
    expect(response.json().error.code).toBe('plugins.confirmation_outdated');
  });

  test('the digest ignores order and timestamps, sees content, and does not follow links', () => {
    const a = join(tmp, 'tree-a');
    const b = join(tmp, 'tree-b');
    for (const dir of [a, b]) mkdirSync(join(dir, 'sub'), { recursive: true });
    writeFileSync(join(a, 'one'), '1');
    writeFileSync(join(a, 'sub', 'two'), '2');
    writeFileSync(join(b, 'sub', 'two'), '2');
    writeFileSync(join(b, 'one'), '1');
    utimesSync(join(b, 'one'), new Date(2001, 1, 1), new Date(2001, 1, 1));
    expect(treeDigest(a)).toBe(treeDigest(b));

    writeFileSync(join(b, 'one'), '2');
    expect(treeDigest(a)).not.toBe(treeDigest(b));

    // A link counts by its target text; the target file is not read.
    const outside = join(tmp, 'outside');
    writeFileSync(outside, 'x');
    symlinkSync(outside, join(a, 'link'));
    const before = treeDigest(a);
    writeFileSync(outside, 'changed');
    expect(treeDigest(a)).toBe(before);
    rmSync(join(a, 'link'));
    symlinkSync(join(tmp, 'elsewhere'), join(a, 'link'));
    expect(treeDigest(a)).not.toBe(before);
  });
});

describe('allowed sources', () => {
  test('matching rules', () => {
    const policy = {
      npm: ['@acme/*', 'one-pkg'],
      git_hosts: ['github.com', '*.example.org'],
      local_path: false,
    };
    expect(sourceAllowed(null, 'npm', 'any@1.0.0')).toBe(true);
    expect(sourceAllowed(policy, 'builtin', 'gmail')).toBe(true);
    expect(sourceAllowed(policy, 'npm', '@acme/x@1.0.0')).toBe(true);
    expect(sourceAllowed(policy, 'npm', 'one-pkg@1.0.0')).toBe(true);
    expect(sourceAllowed(policy, 'npm', '@evil/x@1.0.0')).toBe(false);
    expect(sourceAllowed(policy, 'npm', 'other@1.0.0')).toBe(false);
    expect(sourceAllowed(policy, 'git', `https://github.com/a/b#${'a'.repeat(40)}`)).toBe(true);
    expect(sourceAllowed(policy, 'git', `https://x.example.org/a#${'a'.repeat(40)}`)).toBe(true);
    expect(sourceAllowed(policy, 'git', `https://example.org/a#${'a'.repeat(40)}`)).toBe(false);
    expect(sourceAllowed(policy, 'git', `https://evil.test/a#${'a'.repeat(40)}`)).toBe(false);
    expect(sourceAllowed(policy, 'git', `file:///x#${'a'.repeat(40)}`)).toBe(false);
    expect(sourceAllowed(policy, 'local-path', '/x')).toBe(false);
    expect(sourceAllowed({ ...policy, local_path: true }, 'local-path', '/x')).toBe(true);
  });

  test('the owner sets a list; other sources are refused with 400, and it is audited', async () => {
    const location = plugin('gated');
    expect((await call('GET', '/api/plugins/sources')).json().policy).toBeNull();
    const set = await call('PUT', '/api/plugins/sources', {
      policy: { npm: [], git_hosts: ['github.com'], local_path: false },
    });
    expect(set.statusCode).toBe(200);
    for (const route of ['preview', '']) {
      const response = await call('POST', `/api/plugins${route ? `/${route}` : ''}`, {
        source: 'local-path',
        location,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('plugins.source_not_allowed');
    }
    expect(
      (await call('POST', '/api/plugins/preview', { source: 'npm', location: 'x@1.0.0' }))
        .statusCode,
    ).toBe(400);

    await call('PUT', '/api/plugins/sources', {
      policy: { npm: [], git_hosts: [], local_path: true },
    });
    expect(
      (await call('POST', '/api/plugins/preview', { source: 'local-path', location })).statusCode,
    ).toBe(200);
    await call('PUT', '/api/plugins/sources', { policy: null });
    expect((await call('GET', '/api/plugins/sources')).json().policy).toBeNull();
    expect(
      app.ctx.repos.auditLog.listRecent(200).some((e) => e.action === 'plugin.sources_changed'),
    ).toBe(true);
  });

  test('a local path is canonical: no "..", links resolved, not inside the data folder', async () => {
    const real = plugin('canon');
    const link = join(tmp, 'canon-link');
    symlinkSync(real, link);
    const viaLink = await call('POST', '/api/plugins', { source: 'local-path', location: link });
    expect(viaLink.statusCode).toBe(201);
    const stored = app.ctx.repos.plugins.findByPluginId('canon')!;
    expect(stored.location).toBe(real);

    for (const location of [`${real}/../canon`, 'relative/dir', join(tmp, 'data', 'plugins')]) {
      const response = await call('POST', '/api/plugins/preview', {
        source: 'local-path',
        location,
      });
      expect(response.statusCode, location).toBe(400);
      expect(response.json().error.code).toBe('plugins.invalid_location');
    }
    // A folder that only resolves into the data directory through a link is refused as well.
    const sneaky = join(tmp, 'sneaky');
    symlinkSync(join(tmp, 'data'), sneaky);
    expect(
      (await call('POST', '/api/plugins/preview', { source: 'local-path', location: sneaky }))
        .statusCode,
    ).toBe(400);
  });
});

describe('diagnostics', () => {
  test('points out the missing source list while external plugins exist', async () => {
    const { readDiagnostics } = await import('../diagnostics/report.ts');
    const location = plugin('noticed');
    expect(
      (await call('POST', '/api/plugins', { source: 'local-path', location })).statusCode,
    ).toBe(201);
    expect((await readDiagnostics(app.ctx)).notices).toContain('plugin_sources_open');
    await call('PUT', '/api/plugins/sources', {
      policy: { npm: [], git_hosts: [], local_path: true },
    });
    expect((await readDiagnostics(app.ctx)).notices).not.toContain('plugin_sources_open');
    await call('PUT', '/api/plugins/sources', { policy: null });
  });
});
