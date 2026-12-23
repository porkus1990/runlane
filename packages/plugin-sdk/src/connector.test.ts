import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';
import { SyncError, createFakeConnector, createFakeSystem } from '@runlane/sync-sdk';
import { defineConnector } from './connector.ts';
import { connectorManifestProblems, planConnectorTest } from './connector-check.ts';
import { createConnectorHandlers } from './connector.ts';
import { loadManifest, ManifestError } from './manifest.ts';
import { plugin as template } from '../../../plugins/_template/src/tools.ts';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const templateDir = join(repo, 'plugins/_template');
const tmp = mkdtempSync(join(tmpdir(), 'runlane-connector-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const start = (extra: Record<string, unknown> = {}) => ({
  connector: 'echo',
  config: {},
  method: 'listBoards',
  input: { cursor: null },
  credentials: { token: 'abc' },
  deadlineMs: 5000,
  ...extra,
});

const echo = defineConnector({
  configSchema: createFakeConnector(createFakeSystem()) as never,
  create: () => ({
    ...createFakeConnector(createFakeSystem()),
    async listBoards(_input, ctx) {
      const response = await ctx.fetch('https://api.example.test/b', {
        method: 'POST',
        body: 'hi',
      });
      return {
        boards: [
          { boardId: 'x', name: await response.text(), updatedAt: '2026-01-01T00:00:00.000Z' },
        ],
        nextCursor: null,
        truncated: false,
      };
    },
  }),
});

describe('connector handlers', () => {
  test('a call asks for a fetch, continues with the answer and ends with the result', async () => {
    const handlers = createConnectorHandlers({ echo });
    const first = await handlers.start(start());
    expect(first).toMatchObject({
      kind: 'fetch',
      request: { url: 'https://api.example.test/b', method: 'POST', body: 'hi' },
    });
    if (first.kind !== 'fetch') throw new Error('unreachable');
    const done = await handlers.resume({
      session: first.session,
      response: { status: 200, headers: {}, body: 'pong' },
    });
    expect(done).toMatchObject({ kind: 'done', result: { boards: [{ name: 'pong' }] } });
    // The session is gone afterwards.
    expect(await handlers.resume({ session: first.session, failure: 'failed' })).toMatchObject({
      kind: 'error',
    });
  });

  test('a failed or aborted fetch reaches the connector as an error', async () => {
    const handlers = createConnectorHandlers({ echo });
    const first = await handlers.start(start());
    if (first.kind !== 'fetch') throw new Error('unreachable');
    expect(await handlers.resume({ session: first.session, failure: 'blocked' })).toMatchObject({
      kind: 'error',
      error: { kind: 'permanent' },
    });
    const second = await handlers.start(start());
    if (second.kind !== 'fetch') throw new Error('unreachable');
    expect(handlers.abort({ session: second.session })).toEqual({ aborted: true });
  });

  test('unknown connectors, unknown methods and unexpected throws give fixed errors', async () => {
    const handlers = createConnectorHandlers({ echo });
    expect(await handlers.start(start({ connector: 'nope' }))).toMatchObject({
      kind: 'error',
      error: { kind: 'permanent' },
    });
    const crashing = defineConnector({
      configSchema: echo.configSchema,
      create: () => {
        throw new Error('internal secret text');
      },
    });
    const event = await createConnectorHandlers({ echo: crashing }).start(start());
    expect(JSON.stringify(event)).not.toContain('internal secret text');
    const invalid = defineConnector({
      configSchema: echo.configSchema,
      create: () => {
        throw new SyncError('invalid_config', 'bad');
      },
    });
    expect(await createConnectorHandlers({ echo: invalid }).start(start())).toMatchObject({
      error: { kind: 'invalid_config' },
    });
    await expect(handlers.start(start({ method: 'drop' }))).rejects.toThrow();
  });

  test('the deadline aborts a connector that never answers', async () => {
    const hanging = defineConnector({
      configSchema: echo.configSchema,
      create: () => ({
        ...createFakeConnector(createFakeSystem()),
        listBoards: (_i, ctx) =>
          new Promise((_, reject) =>
            ctx.signal.addEventListener('abort', () =>
              reject(new SyncError('transient', 'aborted')),
            ),
          ),
      }),
    });
    const event = await createConnectorHandlers({ echo: hanging }).start(start({ deadlineMs: 20 }));
    expect(event).toMatchObject({ kind: 'error', error: { kind: 'transient' } });
  });
});

describe('connector checks', () => {
  test('the template connector matches its manifest', () => {
    const { manifest } = loadManifest(templateDir);
    expect(connectorManifestProblems(manifest, template.connectors!)).toEqual([]);
  });

  test('differences to the manifest are reported', () => {
    const { manifest } = loadManifest(templateDir);
    const problems = connectorManifestProblems(
      {
        ...manifest,
        sync: {
          connectors: [
            { ...manifest.sync!.connectors[0]!, version: '9.9.9', capabilities: ['pull'] },
          ],
        },
      },
      { ...template.connectors!, extra: echo },
    );
    expect(problems.join('\n')).toMatch(/Version/);
    expect(problems.join('\n')).toMatch(/Fähigkeiten/);
    expect(problems.join('\n')).toMatch(/extra/);
    expect(connectorManifestProblems(manifest, {}).join()).toMatch(/nicht implementiert/);
  });

  test('test-connector plans the test file of the template and refuses other folders', () => {
    const plan = planConnectorTest(templateDir, repo);
    expect(plan.testFileRelative).toBe('plugins/_template/src/connector.test.ts');
    expect(() => planConnectorTest(join(repo, 'packages/plugin-sdk'), repo)).toThrow(
      /unter plugins/,
    );
    expect(() => planConnectorTest(join(repo, 'plugins/nope'), repo)).toThrow(/nicht gefunden/);
    expect(() => planConnectorTest(join(repo, 'plugins/gmail'), repo)).toThrow(/sync/);
  });

  test('the manifest rules for sync', () => {
    const variant = (patch: Record<string, unknown>) => {
      const dir = join(tmp, `v${Math.random().toString(36).slice(2)}`);
      cpSync(templateDir, dir, { recursive: true, filter: (f) => !f.endsWith('node_modules') });
      const file = join(dir, 'runlane.plugin.json');
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...patch }));
      return dir;
    };
    const problems = (dir: string) => {
      try {
        loadManifest(dir);
        return '';
      } catch (error) {
        return (error as ManifestError).problems.join(' ');
      }
    };
    expect(problems(variant({}))).toBe('');
    expect(problems(variant({ permissions: [] }))).toMatch(/Berechtigung/);
    expect(
      problems(variant({ mcp: { url: 'https://plugin.example.test/mcp' }, tools: {} })),
    ).toMatch(/command/);
    expect(problems(variant({ sync: undefined }))).toMatch(/ohne Konnektoren/);
    expect(
      problems(
        variant({
          sync: { connectors: [{ name: 'a-b', version: '1.0.0', capabilities: ['push'] }] },
        }),
      ),
    ).toMatch(/pull/);
  });
});
