import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { SESSION_COOKIE } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { findViolation } from './board/exec-limits.ts';
import { runLimits } from './runs/limits.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let dataDir: string;
let owner: Record<string, string>;
let project: { id: string; column: string };

const LIMITS = {
  max_cost_usd: 2,
  max_runtime_min: 30,
  allowed_executors: ['claude-code'],
  allowed_models: ['sonnet'],
  allowed_tools: ['gmail.read'],
  allow_schedule: false,
  allowed_runner_labels: ['docker'],
};

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'exec-limits-'));
  app = await createTestApp({ RUNLANE_DATA: dataDir });
  owner = await loginOwner(app);
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies: owner,
    payload: { slug: 'demo', name: 'Demo' },
  });
  project = { id: created.json().project.id, column: created.json().columns[0].id };
});
afterEach(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

function member(role: 'developer' | 'lead') {
  const user = app.ctx.repos.users.create({
    role: 'member',
    email: `${role}@example.org`,
    name: role,
    password_hash: 'unused',
    passkeys: [],
  });
  app.ctx.repos.access.members.create({ user_id: user.id, project_id: project.id, role });
  const token = `synthetic-${role}-session`;
  app.ctx.repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  return { [SESSION_COOKIE]: token };
}

async function setLimits(limits: object, cookies = owner) {
  return app.inject({
    method: 'PUT',
    url: `/api/projects/${project.id}/limits`,
    cookies,
    payload: limits,
  });
}

async function card(cookies: Record<string, string>, extra: object = {}) {
  return app.inject({
    method: 'POST',
    url: `/api/projects/demo/cards`,
    cookies,
    payload: { title: 'c', column_id: project.column, ...extra },
  });
}

async function bearer(scopes: ('api:read' | 'api:write')[], bound: boolean) {
  const made = await app.inject({
    method: 'POST',
    url: '/api/api-tokens',
    cookies: owner,
    payload: { name: 't', scopes, ...(bound ? { project_id: project.id } : {}) },
  });
  return { authorization: `Bearer ${made.json().secret as string}` };
}

const VIOLATIONS: [string, object][] = [
  ['max_cost_usd', { max_cost_usd: 5 }],
  ['max_runtime_min', { max_runtime_min: 60 }],
  ['executor', { executor: 'agent-sdk' }],
  ['model', { model: 'opus' }],
  ['tools', { tools: ['gmail.send'] }],
  ['runner_selector', { runner_selector: { labels: ['gpu'] } }],
  ['runner_selector', { runner_selector: { runner_id: 'r1' } }],
];

describe('findViolation', () => {
  test('no limits or no change means no violation', () => {
    expect(findViolation(undefined, {}, { agent_config: { max_cost_usd: 99 } })).toBeNull();
    const old = { agent_config: { max_cost_usd: 99, tools: ['x'] } };
    expect(findViolation(LIMITS, old, old)).toBeNull();
  });
  test('lowering or removing an excess value is allowed', () => {
    const old = { agent_config: { max_cost_usd: 99, tools: ['x', 'gmail.read'] } };
    expect(
      findViolation(LIMITS, old, { agent_config: { max_cost_usd: 50, tools: ['gmail.read'] } }),
    ).toBeNull();
  });
  test('a missing field adds no limit', () => {
    expect(findViolation({ max_cost_usd: 1 }, {}, { agent_config: { model: 'x' } })).toBeNull();
  });
});

describe('developer inside the bounds', () => {
  test.each(VIOLATIONS)(
    'cannot raise %s over the bounds (create, patch, agent-config)',
    async (field, config) => {
      expect((await setLimits(LIMITS)).statusCode).toBe(200);
      const dev = member('developer');
      const created = await card(dev, { agent_config: config });
      expect(created.statusCode).toBe(403);
      expect(created.json().error.code).toBe('board.limit_exceeded');
      expect(created.json().error.details.field).toBe(field);

      const id = (await card(dev)).json().card.id as string;
      const patched = await app.inject({
        method: 'PATCH',
        url: `/api/cards/${id}`,
        cookies: dev,
        payload: { agent_config: config },
      });
      expect(patched.statusCode).toBe(403);
      expect(patched.json().error.details.field).toBe(field);
      const merged = await app.inject({
        method: 'PATCH',
        url: `/api/cards/${id}/agent-config`,
        cookies: dev,
        payload: config,
      });
      expect(merged.statusCode).toBe(403);
      expect(merged.json().error.code).toBe('board.limit_exceeded');
    },
  );

  test('may set values inside the bounds', async () => {
    await setLimits(LIMITS);
    const dev = member('developer');
    const ok = await card(dev, {
      agent_config: {
        max_cost_usd: 1,
        max_runtime_min: 10,
        executor: 'claude-code',
        model: 'sonnet',
        tools: ['gmail.read'],
        runner_selector: { labels: ['docker'] },
      },
    });
    expect(ok.statusCode).toBe(201);
  });

  test('cannot set a schedule when schedules are off, also not by patch', async () => {
    await setLimits(LIMITS);
    const dev = member('developer');
    const schedule = { cron: '0 8 * * *', tz: 'UTC', until: null };
    const created = await card(dev, { schedule });
    expect(created.statusCode).toBe(403);
    expect(created.json().error.details.field).toBe('schedule');
    const id = (await card(dev)).json().card.id as string;
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/cards/${id}`,
      cookies: dev,
      payload: { schedule },
    });
    expect(patched.statusCode).toBe(403);
    const cleared = await app.inject({
      method: 'PATCH',
      url: `/api/cards/${id}`,
      cookies: dev,
      payload: { schedule: null },
    });
    expect(cleared.statusCode).toBe(200);
  });

  test('a project-bound write token is bound too', async () => {
    await setLimits(LIMITS);
    const headers = await bearer(['api:write'], true);
    const denied = await app.inject({
      method: 'POST',
      url: '/api/projects/demo/cards',
      headers,
      payload: { title: 'c', column_id: project.column, agent_config: { max_cost_usd: 5 } },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe('board.limit_exceeded');
  });

  test('a card that is already over the bounds can change other things', async () => {
    const id = (await card(owner, { agent_config: { max_cost_usd: 9 } })).json().card.id as string;
    await setLimits(LIMITS);
    const dev = member('developer');
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/cards/${id}/agent-config`,
      cookies: dev,
      payload: { max_runtime_min: 5 },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().card.agent_config.max_cost_usd).toBe(9);
  });
});

describe('lead and owner', () => {
  test('lead sets the bounds and configures above and below them', async () => {
    const lead = member('lead');
    expect((await setLimits(LIMITS, lead)).statusCode).toBe(200);
    const stored = (
      await app.inject({ url: `/api/projects/${project.id}`, cookies: owner })
    ).json();
    expect(stored.project.defaults.limits).toEqual(LIMITS);
    for (const config of [{ max_cost_usd: 50, model: 'opus' }, { max_cost_usd: 1 }]) {
      expect((await card(lead, { agent_config: config })).statusCode).toBe(201);
    }
    expect(
      (await card(lead, { schedule: { cron: '0 8 * * *', tz: 'UTC', until: null } })).statusCode,
    ).toBe(201);
  });

  test('owner is not bound and an empty object removes the bounds', async () => {
    await setLimits(LIMITS);
    expect((await card(owner, { agent_config: { max_cost_usd: 50 } })).statusCode).toBe(201);
    expect((await setLimits({})).statusCode).toBe(200);
    const stored = (
      await app.inject({ url: `/api/projects/${project.id}`, cookies: owner })
    ).json();
    expect(stored.project.defaults.limits).toBeUndefined();
  });

  test('developer and tokens cannot set the bounds; unknown fields are rejected', async () => {
    expect((await setLimits(LIMITS, member('developer'))).statusCode).toBe(403);
    const response = await app.inject({
      method: 'PUT',
      url: `/api/projects/${project.id}/limits`,
      headers: await bearer(['api:write'], true),
      payload: LIMITS,
    });
    expect(response.statusCode).toBe(403);
    expect((await setLimits({ max_cost_usd: 1, extra: true })).statusCode).toBe(400);
  });

  test('a project patch without limits keeps them', async () => {
    await setLimits(LIMITS);
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      cookies: owner,
      payload: { defaults: { model: 'm' } },
    });
    expect(patched.json().project.defaults).toEqual({ model: 'm', limits: LIMITS });
  });
});

describe('projects without limits and clamping at run time', () => {
  test('behave as before', async () => {
    const dev = member('developer');
    expect(
      (await card(dev, { agent_config: { max_cost_usd: 500, model: 'any' } })).statusCode,
    ).toBe(201);
  });

  test('numbers of existing cards are cut to the bounds when a run starts', async () => {
    const id = (
      await card(owner, { agent_config: { max_cost_usd: 9, max_runtime_min: 120 } })
    ).json().card.id as string;
    await setLimits(LIMITS);
    const stored = app.ctx.repos.cards.get(id)!;
    const limits = runLimits(app.ctx, stored, app.ctx.repos.projects.get(project.id)!);
    expect(limits.max_cost_usd).toBe(2);
    expect(limits.max_runtime_min).toBe(30);
    expect(stored.agent_config.max_cost_usd).toBe(9);
  });
});
