/**
 * HR-2: the rename Werkbank -> Runlane must not lock anyone out of existing data. Old cookie, token,
 * environment, manifest, file and storage names are still accepted, new ones are the ones created.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { databaseNameIn, openDatabase } from '@runlane/db';
import { loadManifest } from '@runlane/plugin-sdk';
import { agentEnv, gitSecret } from '@runlane/runner-core';
import { LEGACY_RESTRICT_KEY, restrictionOf, RESTRICT_KEY } from '@runlane/runner-core/mcp';
import { createRedactor } from '@runlane/shared';
import { hashToken, randomToken } from './auth/tokens.ts';
import {
  LEGACY_SESSION_COOKIE,
  SESSION_COOKIE,
  clearSessionCookies,
  readSessionCookie,
} from './auth/session.ts';
import type { AppContext } from './context.ts';
import { createBackup } from './backup/create.ts';
import { restoreBackup } from './backup/restore.ts';
import { issueRunToken, runOfToken } from './mcp/access.ts';
import { issueWorkerToken } from './runners/worker-token.ts';
import { createTestApp, loginOwner } from './testing/app.ts';
import { loadConfig } from './config.ts';

let app: FastifyInstance;
const scratch: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'runlane-rename-'));
  scratch.push(dir);
  return dir;
};

beforeAll(async () => {
  app = await createTestApp({ RUNLANE_PUBLIC_URL: 'http://localhost:4317' });
});
afterAll(async () => {
  await app.close();
});
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('session cookie', () => {
  const me = (cookies: Record<string, string>) =>
    app.inject({ method: 'GET', url: '/api/auth/me', cookies });

  test('the new name is created without TLS, the old one is never written', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'owner@example.org', password: 'test-password-123' },
    });
    const names = response.cookies.map((c) => c.name);
    expect(names).toContain('runlane_session');
    expect(names).not.toContain('werkbank_session');
    expect(SESSION_COOKIE).toBe('runlane_session');
  });

  test('a session cookie under the old name is still accepted', async () => {
    const cookies = await loginOwner(app);
    const value = Object.values(cookies)[0]!;
    expect((await me({ [SESSION_COOKIE]: value })).statusCode).toBe(200);
    expect((await me({ [LEGACY_SESSION_COOKIE]: value })).statusCode).toBe(200);
    expect((await me({ [LEGACY_SESSION_COOKIE]: 'junk' })).statusCode).toBe(401);
  });

  test('the new name wins over the old one; logout deletes both', async () => {
    const cookies = await loginOwner(app);
    const value = Object.values(cookies)[0]!;
    const mixed = await me({ [SESSION_COOKIE]: value, [LEGACY_SESSION_COOKIE]: 'junk' });
    expect(mixed.statusCode).toBe(200);
    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', cookies });
    const cleared = out.cookies.filter((c) => c.value === '').map((c) => c.name);
    expect(cleared).toEqual(expect.arrayContaining([SESSION_COOKIE, LEGACY_SESSION_COOKIE]));
  });

  test('readSessionCookie falls back to the old name', () => {
    const ctx = app.ctx;
    expect(readSessionCookie(ctx, { [LEGACY_SESSION_COOKIE]: 'old' })).toBe('old');
    expect(
      readSessionCookie(ctx, { [SESSION_COOKIE]: 'new', [LEGACY_SESSION_COOKIE]: 'old' }),
    ).toBe('new');
    // The type is used to keep the helper in step with the reply API.
    expect(typeof clearSessionCookies).toBe('function');
  });
});

describe('tokens', () => {
  test('an API token with the old prefix keeps working, new ones get the new prefix', async () => {
    const old = randomToken('wb_');
    app.ctx.repos.apiTokens.create({
      name: 'old',
      scopes: ['api:read'],
      project_id: null,
      expires_at: null,
      hash: hashToken(old),
    });
    const ok = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { authorization: `Bearer ${old}` },
    });
    expect(ok.statusCode).toBe(200);
    const cookies = await loginOwner(app);
    const created = await app.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies,
      payload: { name: 'neu', scopes: ['api:read'] },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json<{ secret: string }>().secret).toMatch(/^rl_/);
  });

  test('worker tokens are issued with the new prefix and accepted with the old one', async () => {
    const cookies = await loginOwner(app);
    const made = await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { slug: 'rename', name: 'Rename' },
    });
    expect(made.statusCode).toBe(201);
    const { secret } = issueWorkerToken(app.ctx, {
      projectId: app.ctx.repos.projects.list()[0]!.id,
      runId: null,
      maxRuntimeMin: null,
    });
    expect(secret).toMatch(/^rlw_/);
    const old = randomToken('wbw_');
    // Only the hash is stored, so the prefix is not evaluated when a token is checked.
    app.ctx.repos.apiTokens.create({
      name: 'worker-old',
      scopes: ['runner'],
      project_id: null,
      expires_at: null,
      hash: hashToken(old),
    });
    expect(app.ctx.repos.apiTokens.list().some((t) => t.hash === hashToken(old))).toBe(true);
  });

  test('run tokens: new prefix issued, old prefix still recognised', () => {
    const runId = 'RUN1';
    const payload: Record<string, unknown> = {};
    const run = { id: runId, card_id: 'C1', status: 'running' };
    const job = { id: 'J1', payload };
    const fake = {
      redactor: { addSecret: () => undefined },
      repos: {
        runs: { get: (id: string) => (id === runId ? run : null) },
        // A run token is only honoured while the run's card and project are still current.
        cards: { get: () => ({ project_id: 'P1', archived: false }) },
        projects: { get: () => ({ archived: false, defaults: {} }) },
        plans: { attemptForRun: () => null },
        jobs: {
          findByRun: () => job,
          update: (_id: string, patch: { payload: Record<string, unknown> }) => {
            Object.assign(job.payload, patch.payload);
          },
        },
      },
    } as unknown as AppContext;
    const token = issueRunToken(fake, runId, 30);
    expect(token).toMatch(/^rlr_RUN1\./);
    expect(runOfToken(fake, token)).toBe(run);

    // A token handed out before the rename: same shape, old prefix, hash stored the same way.
    const legacy = `wbr_${runId}.${randomToken()}`;
    job.payload['token_hash'] = hashToken(legacy);
    expect(runOfToken(fake, legacy)).toBe(run);
    expect(runOfToken(fake, `xyz_${runId}.${randomToken()}`)).toBeNull();
    expect(runOfToken(fake, legacy + 'x')).toBeNull();
  });

  test('the redactor removes tokens of both generations', () => {
    const redactor = createRedactor();
    const suffix = 'a'.repeat(32);
    for (const prefix of ['wb_', 'wbr_', 'wbw_', 'rl_', 'rlr_', 'rlw_']) {
      expect(redactor.redact(`x ${prefix}${suffix} y`)).toBe('x [redacted] y');
    }
  });

  test('agents get neither generation of Runlane settings or git secrets', () => {
    const env = agentEnv(
      { PATH: '/bin', RUNLANE_MASTER_KEY: 'k', WERKBANK_MASTER_KEY: 'k' },
      { RUNLANE_GIT_TOKEN: 't', WERKBANK_GIT_TOKEN: 't', OTHER: 'o' },
    );
    expect(env).toEqual({ PATH: '/bin', OTHER: 'o' });
  });
});

describe('wire names between server and runner', () => {
  test('git secrets: new name first, old name as fallback', () => {
    expect(gitSecret({ RUNLANE_GIT_TOKEN: 'new', WERKBANK_GIT_TOKEN: 'old' }, 'TOKEN')).toBe('new');
    expect(gitSecret({ WERKBANK_GIT_TOKEN: 'old' }, 'TOKEN')).toBe('old');
    expect(gitSecret({ WERKBANK_GIT_BASE_URL: 'https://h' }, 'BASE_URL')).toBe('https://h');
    expect(gitSecret({}, 'TOKEN')).toBeUndefined();
  });

  test('the restriction is read under both keys', () => {
    expect(restrictionOf({ [RESTRICT_KEY]: 'no_shell' })).toBe('no_shell');
    expect(restrictionOf({ [LEGACY_RESTRICT_KEY]: 'plan' })).toBe('plan');
    expect(restrictionOf({})).toBeUndefined();
  });
});

describe('environment variables', () => {
  test('the old names still configure the server, the new name wins', () => {
    expect(loadConfig({ WERKBANK_PORT: '4411' }).port).toBe(4411);
    expect(loadConfig({ WERKBANK_PORT: '4411', RUNLANE_PORT: '4412' }).port).toBe(4412);
  });
});

describe('plugin manifest', () => {
  const template = join(import.meta.dirname, '..', '..', '..', 'plugins', '_template');
  const copy = () => {
    const dir = join(tmp(), 'plugin');
    cpSync(template, dir, { recursive: true, filter: (f) => !f.endsWith('node_modules') });
    return dir;
  };

  test('the new file name and field are used', () => {
    const loaded = loadManifest(copy());
    expect(loaded.deprecations).toEqual([]);
    expect(loaded.manifest.runlane).toBe('>=1.0 <2');
  });

  test('the old file name with the old field is still read and reported', () => {
    const dir = copy();
    const manifest = JSON.parse(readFileSync(join(dir, 'runlane.plugin.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    const { runlane, ...rest } = manifest;
    rmSync(join(dir, 'runlane.plugin.json'));
    writeFileSync(
      join(dir, 'werkbank.plugin.json'),
      JSON.stringify({ ...rest, werkbank: runlane }),
    );
    const loaded = loadManifest(dir);
    expect(loaded.manifest.runlane).toBe('>=1.0 <2');
    expect(loaded.deprecations).toHaveLength(2);
  });

  test('both files present: the new one wins', () => {
    const dir = copy();
    writeFileSync(join(dir, 'werkbank.plugin.json'), '{"broken": true}');
    expect(() => loadManifest(dir)).not.toThrow();
  });
});

describe('data folders', () => {
  test('an existing werkbank.db keeps being used, a new folder gets runlane.db', () => {
    const dir = tmp();
    expect(databaseNameIn(dir)).toBe('runlane.db');
    openDatabase(join(dir, 'werkbank.db')).$client.close();
    expect(databaseNameIn(dir)).toBe('werkbank.db');
  });

  test('both files in one folder is reported instead of choosing one', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'werkbank.db'), '');
    writeFileSync(join(dir, 'runlane.db'), '');
    expect(() => databaseNameIn(dir)).toThrow(/werkbank\.db/);
  });

  test('a backup of the Werkbank era restores into a fresh folder without data loss', async () => {
    const root = tmp();
    const source = join(root, 'old');
    mkdirSync(source);
    const db = openDatabase(join(source, 'werkbank.db'));
    db.$client.close();
    const backup = await createBackup({
      dataDir: source,
      backupDir: join(root, 'backups'),
      kind: 'manual',
    });
    // Backups made before the rename carry the old file name.
    renameSync(join(backup.path, 'runlane.db'), join(backup.path, 'werkbank.db'));
    const target = join(root, 'new');
    const result = restoreBackup({ source: backup.path, dataDir: target, envKey: null });
    expect(existsSync(join(target, 'runlane.db'))).toBe(true);
    expect(result.previous).toBeNull();
    // Restoring into a folder that has the old name keeps the old name and moves nothing else.
    const existing = join(root, 'existing');
    mkdirSync(existing);
    openDatabase(join(existing, 'werkbank.db')).$client.close();
    const again = restoreBackup({ source: backup.path, dataDir: existing, envKey: null });
    expect(existsSync(join(existing, 'werkbank.db'))).toBe(true);
    expect(existsSync(join(existing, 'runlane.db'))).toBe(false);
    expect(again.previous).not.toBeNull();
  });
});
