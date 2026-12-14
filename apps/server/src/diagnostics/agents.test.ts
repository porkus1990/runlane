import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { claudeLogin } from '../connections/claude-login.ts';
import { codexLogin } from '../connections/codex-login.ts';
import { createTestApp } from '../testing/app.ts';
import { readAgents } from './agents.ts';

vi.mock('@werkbank/runner-core', { spy: true });
vi.mock('../connections/claude-login.ts', () => ({ claudeLogin: vi.fn() }));
vi.mock('../connections/codex-login.ts', () => ({ codexLogin: vi.fn() }));
import { onPath } from '@werkbank/runner-core';

let app: FastifyInstance;
const now = new Date('2026-01-02T12:00:00.000Z');

beforeEach(async () => {
  app = await createTestApp();
  vi.mocked(codexLogin).mockReset().mockResolvedValue('chatgpt');
  vi.mocked(claudeLogin).mockReset().mockResolvedValue('connected');
  vi.mocked(onPath).mockReturnValue(true);
});
afterEach(async () => {
  vi.useRealTimers();
  await app.close();
});

function runner(kind: 'embedded' | 'remote' | 'cloud', status: 'online' | 'busy', lastSeen = now) {
  return app.ctx.repos.runners.create({
    name: kind,
    kind,
    status,
    limits: { max_parallel: 1, resources: {} },
    last_seen_at: lastSeen.toISOString(),
    capabilities: {
      executors: ['codex-cli', 'claude-code'],
      tools: [],
      labels: [],
      os: 'linux',
    },
  });
}

test('ten concurrent snapshots share a process and reuse the per-context TTL', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  runner('embedded', 'busy');
  const results = await Promise.all(Array.from({ length: 10 }, () => readAgents(app.ctx)));
  expect(results[0]).toEqual([
    { executor: 'codex-cli', login: 'chatgpt', online: 0, busy: 1, offline: 0 },
    { executor: 'claude-code', login: 'connected', online: 0, busy: 1, offline: 0 },
  ]);
  for (const result of results) expect(result).toEqual(results[0]);
  expect(codexLogin).toHaveBeenCalledOnce();
  expect(claudeLogin).toHaveBeenCalledOnce();
  vi.setSystemTime(now.getTime() + 14_999);
  await readAgents(app.ctx);
  expect(codexLogin).toHaveBeenCalledOnce();
  vi.setSystemTime(now.getTime() + 15_000);
  await readAgents(app.ctx);
  expect(codexLogin).toHaveBeenCalledTimes(2);
  expect(claudeLogin).toHaveBeenCalledTimes(2);
});

test('remote, cloud and stale embedded reports do not start local processes', async () => {
  runner('remote', 'online');
  runner('cloud', 'busy');
  runner('embedded', 'online', new Date(now.getTime() - 90_000));
  for (const row of await readAgents(app.ctx, now.getTime())) {
    expect(row).toMatchObject({ login: 'unknown', online: 1, busy: 1, offline: 1 });
  }
  expect(codexLogin).not.toHaveBeenCalled();
  expect(claudeLogin).not.toHaveBeenCalled();
});

test('reports one absent local CLI and preserves unknown output from the other', async () => {
  runner('embedded', 'online');
  vi.mocked(onPath).mockImplementation((program) => program === 'claude');
  vi.mocked(claudeLogin).mockResolvedValue('unknown');
  const rows = await readAgents(app.ctx, now.getTime());
  expect(rows.map(({ login }) => login)).toEqual(['unavailable', 'unknown']);
  expect(codexLogin).not.toHaveBeenCalled();
  expect(claudeLogin).toHaveBeenCalledOnce();
});
