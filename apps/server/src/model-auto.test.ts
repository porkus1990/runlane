/** Model choice `auto` (PLAN 6.8): rule table, settings API and the model stored on a run. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { ReportedCapabilities } from '@werkbank/runner-core';
import type { Column } from '@werkbank/shared';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let columns: Column[];

beforeEach(async () => {
  app = await createTestApp();
  await app.ready();
  cookies = await loginOwner(app);
  columns = (await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' })).columns;
});
afterEach(() => app.close());

async function api(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

/** Model stored on a run that was started by hand for a new card. */
async function modelOf(patch: object, executor = 'claude-code'): Promise<string | null> {
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: columns.find((c) => c.role === 'backlog')!.id,
    title: 'Aufgabe',
    body: 'Tu was.',
    acceptance: '- [ ] fertig',
    kind: 'research',
    agent_config: { executor },
    ...patch,
  });
  return (await api('POST', `/api/cards/${card.id}/runs`)).run.model;
}

test('the standard rules pick the model by kind, label and text length', async () => {
  await api('POST', '/api/projects/demo/repos', { provider: 'local', name: 'd', local_path: '/x' });
  expect(await modelOf({})).toBe('haiku');
  expect(await modelOf({ kind: 'action' })).toBe('haiku');
  expect(await modelOf({ kind: 'code' })).toBeNull();
  expect(await modelOf({ kind: 'code', labels: ['Gross'] })).toBe('opus');
  expect(await modelOf({ kind: 'code', body: 'x'.repeat(2001) })).toBe('opus');
  expect(await modelOf({ agent_config: { executor: 'claude-code', model: 'opus' } })).toBe('opus');
  // `agent-sdk` only exists in the server and takes part in `auto` too.
  expect(await modelOf({ kind: 'action' }, 'agent-sdk')).toBe('haiku');
  expect(await modelOf({ kind: 'code', labels: ['gross'] }, 'agent-sdk')).toBe('opus');
});

test('rules and model lists can be changed and reset', async () => {
  const before = await api('GET', '/api/models');
  expect(before.executors['claude-code']).toMatchObject({ small: 'haiku', strong: 'opus' });

  await api('PUT', '/api/models', {
    rules: [{ kinds: ['research'], tier: 'strong' }],
    executors: {
      fake: { models: ['klein', 'gross'], small: 'klein', default: '', strong: 'gross' },
    },
  });
  expect(await modelOf({}, 'fake')).toBe('gross');
  // No rule matches and there is no default model: the executor decides.
  expect(await modelOf({ kind: 'action' }, 'fake')).toBeNull();

  const reset = await api('PUT', '/api/models', {});
  expect(reset.rules).toEqual(before.rules);
  expect(reset.executors.fake).toBeUndefined();
});

test('a tier must name a model of the list, and tokens may not write', async () => {
  const bad = await app.inject({
    method: 'PUT',
    url: '/api/models',
    cookies,
    payload: { executors: { fake: { models: [], small: 'x', default: '', strong: '' } } },
  });
  expect(bad.statusCode).toBe(400);
  const anonymous = await app.inject({ method: 'PUT', url: '/api/models', payload: {} });
  expect(anonymous.statusCode).toBe(401);
});

test('models reported by a runner fill the list of an executor the server does not have', async () => {
  app.ctx.repos.runners.create({
    name: 'fern',
    kind: 'remote',
    token_id: null,
    capabilities: {
      executors: ['fern-cli'],
      os: 'linux',
      tools: [],
      labels: [],
      models: { 'fern-cli': [{ id: 'mini', label: 'Mini', tier: 'small' }] },
    } as ReportedCapabilities,
    limits: { max_parallel: 1, resources: {} },
    status: 'offline',
    last_seen_at: null,
    version: null,
  });
  const { executors } = await api('GET', '/api/models');
  expect(executors['fern-cli']).toEqual({
    models: ['mini'],
    small: 'mini',
    default: '',
    strong: '',
  });
  expect(await modelOf({ kind: 'action' }, 'fern-cli')).toBe('mini');
});
