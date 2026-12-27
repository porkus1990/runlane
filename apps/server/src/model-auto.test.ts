/** Model choice `auto` (PLAN 6.8): rule table, settings API and the model stored on a run. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { ReportedCapabilities } from '@runlane/runner-core';
import type { Column } from '@runlane/shared';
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
  expect(await modelOf({ kind: 'code' })).toBe('sonnet');
  expect(await modelOf({ kind: 'code', labels: ['Gross'] })).toBe('opus');
  expect(await modelOf({ kind: 'code', body: 'x'.repeat(2001) })).toBe('opus');
  expect(await modelOf({ agent_config: { executor: 'claude-code', model: 'opus' } })).toBe('opus');
  // `agent-sdk` only exists in the server and takes part in `auto` too.
  expect(await modelOf({ kind: 'action' }, 'agent-sdk')).toBe('haiku');
  expect(await modelOf({ kind: 'code', labels: ['gross'] }, 'agent-sdk')).toBe('opus');
});

test('without a rule a connected runner does not get the first model of its list', async () => {
  await api('POST', '/api/projects/demo/repos', { provider: 'local', name: 'd', local_path: '/x' });
  app.ctx.repos.runners.create({
    name: 'claude',
    kind: 'embedded',
    capabilities: {
      os: 'linux',
      executors: ['claude-code'],
      tools: [],
      labels: [],
      models: {
        'claude-code': [
          { id: 'fable', label: 'Fable' },
          { id: 'opus', label: 'Opus', tier: 'strong' },
          { id: 'sonnet', label: 'Sonnet' },
          { id: 'haiku', label: 'Haiku', tier: 'small' },
        ],
      },
    } as ReportedCapabilities,
    limits: { max_parallel: 1, resources: {} },
  });
  expect(await modelOf({ kind: 'code' })).toBe('sonnet');
  const fable = { executor: 'claude-code', model: 'fable' };
  expect(await modelOf({ kind: 'code', agent_config: fable })).toBe('fable');
});

test('rules and model lists can be changed and reset', async () => {
  const before = await api('GET', '/api/models');
  expect(before.executors['claude-code']).toMatchObject({
    small: 'haiku',
    default: 'sonnet',
    strong: 'opus',
  });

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
  app.ctx.repos.runners.create({
    name: 'placeholder only',
    kind: 'embedded',
    capabilities: {
      os: 'linux',
      executors: ['fake'],
      tools: [],
      labels: [],
      models: { fake: [{ id: 'auto', label: 'Automatic' }] },
    } as ReportedCapabilities,
    limits: { max_parallel: 1, resources: {} },
  });
  expect(await modelOf({ kind: 'action' }, 'fake')).toBeNull();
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

test('models reported by a project runner fill the list of an executor the server does not have', async () => {
  const project = app.ctx.repos.projects.findBySlug('demo')!;
  const credential = app.ctx.repos.apiTokens.create({
    name: 'fern',
    hash: 'synthetic-fern-runner',
    project_id: project.id,
    scopes: ['runner'],
    expires_at: null,
  });
  app.ctx.repos.runners.create({
    name: 'fern',
    kind: 'remote',
    token_id: credential.id,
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

test('a different runner model is neither suggested nor accepted manually', async () => {
  await api('POST', '/api/projects/demo/repos', { provider: 'local', name: 'd', local_path: '/x' });
  const runner = (name: string, model: string) =>
    app.ctx.repos.runners.create({
      name,
      kind: 'embedded',
      capabilities: {
        os: 'linux',
        executors: ['fake'],
        tools: [],
        labels: [],
        models: { fake: [{ id: model, label: model, tier: 'small' }] },
      } as ReportedCapabilities,
      limits: { max_parallel: 1, resources: {} },
    });
  const selected = runner('selected', 'local');
  runner('other', 'foreign');
  await api('PUT', '/api/models', {
    executors: { fake: { models: ['foreign'], small: 'foreign', default: '', strong: '' } },
  });
  const create = (model: string) =>
    api('POST', '/api/projects/demo/cards', {
      column_id: columns.find((column) => column.role === 'backlog')!.id,
      title: 'Update docs',
      body: 'Describe the existing setup.',
      kind: 'code',
      labels: ['docs'],
      agent_config: { executor: 'fake', model, runner_selector: { runner_id: selected.id } },
    });
  const { card: automatic } = await create('auto');
  const preview = await api('GET', `/api/cards/${automatic.id}/runs`);
  expect(preview.cost.model_selection).toMatchObject({
    model: 'local',
    rule: 'documentation',
    tier: 'small',
    alternatives: [],
    blocked: false,
  });
  expect((await api('POST', `/api/cards/${automatic.id}/runs`)).run.model).toBe('local');
  const { card: manual } = await create('foreign');
  const unavailable = await app.inject({
    method: 'POST',
    url: `/api/cards/${manual.id}/runs`,
    cookies,
  });
  expect(unavailable.statusCode, unavailable.body).toBe(422);
  expect(unavailable.json()).toMatchObject({ error: { code: 'models.ineligible' } });
});

test('model requirements apply before ranking and remain active with task ranking disabled', async () => {
  await api('POST', '/api/projects/demo/repos', { provider: 'local', name: 'd', local_path: '/x' });
  const project = app.ctx.repos.projects.findBySlug('demo')!;
  app.ctx.repos.projects.update(project.id, { defaults: { model_data_class: 'restricted' } });
  app.ctx.repos.runners.create({
    name: 'embedded',
    kind: 'embedded',
    capabilities: {
      os: 'linux',
      executors: ['fake'],
      tools: [],
      labels: [],
      models: {
        fake: [
          {
            id: 'strong',
            label: 'Strong',
            tier: 'strong',
            context_bytes: 4096,
            data_classes: ['restricted'],
            tools: ['files'],
          },
          { id: 'no-tool', label: 'No tool', context_bytes: 8192, data_classes: ['restricted'] },
          { id: 'public', label: 'Public', context_bytes: 8192, tools: ['files'] },
          {
            id: 'suitable',
            label: 'Suitable',
            context_bytes: 8192,
            data_classes: ['restricted'],
            tools: ['files'],
          },
        ],
      },
    } as ReportedCapabilities,
    limits: { max_parallel: 1, resources: {} },
  });
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: columns.find((column) => column.role === 'backlog')!.id,
    title: 'Security change',
    body: 'Update the existing validation.',
    kind: 'code',
    labels: ['security'],
    agent_config: {
      executor: 'fake',
      model_requirements: { context_bytes: 8192, tools: ['files'] },
    },
  });
  const url = `/api/cards/${card.id}/runs`;
  expect((await api('GET', url)).cost.model_selection).toMatchObject({
    model: 'suitable',
    tier: 'strong',
    independent_review: true,
    alternatives: [],
    blocked: false,
  });
  await api('PUT', '/api/models', { task_ranking: false });
  expect((await api('GET', url)).cost.model_selection).toMatchObject({
    model: 'suitable',
    tier: 'default',
    independent_review: true,
    alternatives: [],
    blocked: false,
  });
  expect((await api('POST', url)).run.model).toBe('suitable');
});
test('model evidence includes only accepted work of the selected project', async () => {
  await modelOf({ kind: 'action' });
  const run = app.ctx.repos.runs.list()[0]!;
  app.ctx.repos.runs.update(run.id, {
    usage: { cost_usd: 1.75 },
    status: 'succeeded',
    finished_at: new Date().toISOString(),
  });
  app.ctx.repos.cardEvents.create({
    card_id: run.card_id,
    type: 'accepted',
    actor: 'system',
    payload: {},
  });
  const report = await api('GET', '/api/models/report?project=demo&days=90');
  expect(report.summary).toMatchObject([{ orders: 1, accepted: 1, cost_per_accepted: 1.75 }]);
  await api('POST', '/api/projects', { slug: 'other', name: 'Other' });
  expect((await api('GET', '/api/models/report?project=other')).entries).toEqual([]);
  expect(
    (await app.inject({ method: 'GET', url: '/api/models/report?project=demo' })).statusCode,
  ).toBe(401);
});
