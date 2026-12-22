import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { newId } from '@werkbank/db';
import { STRICT_COST_FIXTURE } from '@werkbank/runner-core';
import type { Card, PriceVersionInput, Project, Runner } from '@werkbank/shared';
import { hashToken, randomToken } from './auth/tokens.ts';
import { costBalance, priceEstimate, reconcileCosts } from './runs/costs.ts';
import { runService } from './runs/service.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let directory: string;
let owner: Record<string, string>;
let project: Project;
let columnId: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'runlane-costs-'));
  app = await createTestApp({ WERKBANK_DATA: directory });
  owner = await loginOwner(app);
  const response = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies: owner,
    payload: {
      slug: 'cost-test',
      name: 'Cost test',
      defaults: {
        strict_budget: true,
        daily_budget_micros: 10_000_000,
        max_parallel_runs: 2,
      },
    },
  });
  expect(response.statusCode).toBe(201);
  project = response.json().project;
  columnId = response.json().columns[0].id;
});

afterEach(async () => {
  await app.close();
  rmSync(directory, { recursive: true, force: true });
});

const price = (changes: Partial<PriceVersionInput> = {}): PriceVersionInput => ({
  operation_id: newId(),
  provider: 'fake',
  model: 'fixture',
  units_per_rate: 1,
  input_rate_micros: 3_000_000,
  output_rate_micros: 5_000_000,
  tool_rate_micros: 0,
  minimum_micros: 0,
  currency: 'USD',
  fx: null,
  valid_from: '2020-01-01T00:00:00.000Z',
  valid_until: null,
  ...changes,
});

async function createPrice(input = price()) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/automation/prices',
    cookies: owner,
    payload: input,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json().price;
}

function card(executor = 'fake'): Card {
  return app.ctx.repos.cards.create({
    project_id: project.id,
    column_id: columnId,
    kind: 'research',
    title: 'Cost test',
    body: 'Document existing behavior.',
    agent_config: { executor, max_cost_usd: 7 },
  });
}

function runner(): Runner {
  return app.ctx.repos.runners.create({
    kind: 'embedded',
    name: newId(),
    status: 'online',
    capabilities: { executors: ['fake'], os: 'linux', tools: [STRICT_COST_FIXTURE], labels: [] },
    limits: { max_parallel: 2, resources: {} },
  });
}

test('B04 uses exact USD micros, an explicit fixed EUR quote, and immutable validity versions', async () => {
  const input = price();
  const version = await createPrice(input);
  expect(await createPrice(input)).toEqual(version);
  expect(priceEstimate(app.ctx.repos, 'fake', null, 1, 1, 0).estimate_micros).toBe(8_000_000);
  expect(priceEstimate(app.ctx.repos, 'fake', null, 1, 1).estimate_micros).toBeNull();
  expect(priceEstimate(app.ctx.repos, 'codex-cli', 'unknown', 1, 1, 0).estimate_micros).toBeNull();
  const eur = await createPrice(
    price({
      provider: 'openai',
      model: 'test-model',
      currency: 'EUR',
      fx: {
        usd_micros_per_eur: 1_100_000,
        source: 'Test fixture',
        quoted_at: '2019-12-31T12:00:00.000Z',
      },
    }),
  );
  expect(eur).toMatchObject({ input_rate_micros: 3_300_000, output_rate_micros: 5_500_000 });
  expect(priceEstimate(app.ctx.repos, 'codex-cli', 'test-model', 1, 1, 0).estimate_micros).toBe(
    8_800_000,
  );
  const conflict = await app.inject({
    method: 'POST',
    url: '/api/automation/prices',
    cookies: owner,
    payload: { ...input, tool_rate_micros: 1 },
  });
  expect(conflict.json().error.code).toBe('costs.stale');
  await createPrice(
    price({ valid_from: '2020-01-02T00:00:00.000Z', valid_until: '2020-01-03T00:00:00.000Z' }),
  );
  expect(priceEstimate(app.ctx.repos, 'fake', null, 1, 1, 0).price_version_id).toBeNull();
});

test('B04 rejects a CLI in strict mode and denies price changes to a scoped token', async () => {
  const token = randomToken();
  app.ctx.repos.apiTokens.create({
    name: 'Read project',
    hash: hashToken(token),
    scopes: ['api:read', 'api:write'],
    project_id: project.id,
  });
  const denied = await app.inject({
    method: 'POST',
    url: '/api/automation/prices',
    headers: { authorization: 'Bearer ' + token },
    payload: price(),
  });
  expect(denied.statusCode).toBe(403);
  const c = card('codex-cli');
  const response = await app.inject({
    method: 'POST',
    url: '/api/cards/' + c.id + '/runs',
    cookies: owner,
  });
  expect(response.statusCode, response.body).toBe(422);
  expect(response.json().error.code).toBe('costs.unbounded');
  expect(app.ctx.repos.runs.listByCard(c.id)).toHaveLength(0);
});

test('B05 grants one of two simultaneous seven-dollar attempts and counts repeated final receipts once', async () => {
  await createPrice();
  const service = runService(app.ctx);
  const first = service.enqueue(card().id, { actor: 'system' });
  const second = service.enqueue(card().id, { actor: 'system' });
  const hosts = [runner(), runner()];
  const [yes, no] = await Promise.all(hosts.map((host) => service.claim(host)));
  expect(yes?.run.id).toBe(first.id);
  expect(yes?.limits.strict_cost_micros).toBe(7_000_000);
  expect(no).toBeNull();
  expect(service.get(second.id).status).toBe('queued');

  const usage = {
    type: 'event',
    run_id: first.id,
    seq: 1,
    event: {
      type: 'usage',
      payload: { cost_usd: 2 },
    },
  } as const;
  await service.event(hosts[0]!.id, usage);
  await service.event(hosts[0]!.id, usage);
  expect(costBalance(app.ctx.repos, new Date(), project)).toMatchObject({
    charged_micros: 2_000_000,
    held_micros: 5_000_000,
    available_micros: 3_000_000,
  });
  const finish = {
    type: 'finished',
    run_id: first.id,
    status: 'succeeded',
    exit_reason: null,
    usage: { cost_usd: 4 },
    result: null,
    session_ref: null,
  } as const;
  await service.finished(hosts[0]!.id, finish);
  await service.finished(hosts[0]!.id, finish);
  expect(costBalance(app.ctx.repos, new Date(), project)).toMatchObject({
    charged_micros: 4_000_000,
    held_micros: 0,
    available_micros: 6_000_000,
  });
  expect(app.ctx.repos.costs.hold(first.id)).toMatchObject({
    state: 'final',
    attempt_id: first.id,
  });
});

test('B06 holds an uncertain timeout across midnight and records a late overrun once', async () => {
  await createPrice();
  const host = runner();
  const service = runService(app.ctx);
  const queued = service.enqueue(card().id, { actor: 'system' });
  const assigned = await service.claim(host);
  expect(assigned?.run.id).toBe(queued.id);
  for (const [seq, cost_usd] of [
    [1, 6.999999],
    [2, 7],
  ] as const) {
    await service.event(host.id, {
      type: 'event',
      run_id: queued.id,
      seq,
      event: { type: 'usage', payload: { cost_usd } },
    });
  }
  expect(
    service.events(queued.id).filter((event) => event.payload.message === 'costs.warning'),
  ).toHaveLength(1);
  const timeout = {
    type: 'finished',
    run_id: queued.id,
    status: 'timed_out',
    exit_reason: 'timed_out',
    usage: null,
    result: null,
    session_ref: null,
  } as const;
  await service.finished(host.id, timeout);
  await service.finished(host.id, timeout);
  expect(app.ctx.repos.costs.hold(queued.id)).toMatchObject({
    state: 'uncertain',
    charged_micros: 7_000_000,
  });

  expect(() => service.enqueue(card().id, { actor: 'system' })).toThrow(/verbleibende Budget/);

  const tomorrow = new Date(Date.now() + 24 * 3_600_000);
  reconcileCosts(app.ctx, tomorrow);
  expect(app.ctx.repos.costs.hold(queued.id)).toMatchObject({ state: 'uncertain' });

  const receipt = {
    ...timeout,
    status: 'succeeded',
    exit_reason: null,
    usage: { cost_usd: 7.000001 },
  } as const;
  await service.finished(host.id, receipt);
  await service.finished(host.id, receipt);
  expect(app.ctx.repos.costs.hold(queued.id)).toMatchObject({
    state: 'final',
    charged_micros: 7_000_001,
  });
  expect(app.ctx.repos.costs.incidents('fake')).toHaveLength(1);
  expect(() => service.enqueue(card().id, { actor: 'system' })).toThrow(/Abrechnungsvorfalls/);
});

test('B05 keeps the unspent portion of a lost attempt reserved after the next day', async () => {
  await createPrice();
  const host = runner();
  const service = runService(app.ctx);
  const queued = service.enqueue(card().id, { actor: 'system' });
  await service.claim(host);
  await service.runnerLost(host.id);
  const tomorrow = new Date(Date.now() + 24 * 3_600_000);
  reconcileCosts(app.ctx, tomorrow);
  expect(costBalance(app.ctx.repos, tomorrow, project)).toMatchObject({
    charged_micros: 0,
    held_micros: 7_000_000,
    available_micros: 3_000_000,
    unknown_cost_runs: 1,
  });

  const endpoint = '/api/projects/' + project.id + '/costs/' + queued.id + '/reconcile';
  const settlement = {
    operation_id: newId(),
    expected_charged_micros: 0,
    total_micros: 0,
    receipt_ref: 'test/voided-by-provider',
  };
  const submit = (payload: typeof settlement & { correction?: boolean }) =>
    app.inject({ method: 'POST', url: endpoint, cookies: owner, payload });
  expect((await submit({ ...settlement, expected_charged_micros: 1 })).statusCode).toBe(409);
  expect((await submit(settlement)).json().hold.state).toBe('final');
  expect((await submit(settlement)).json().hold.state).toBe('final');
  expect((await submit({ ...settlement, total_micros: 1 })).statusCode).toBe(409);
  expect(costBalance(app.ctx.repos, new Date(), project)).toMatchObject({
    held_micros: 0,
    available_micros: 10_000_000,
  });

  // A later runner receipt has a different event key than the manual settlement.
  const contradiction = {
    type: 'finished',
    run_id: queued.id,
    status: 'succeeded',
    exit_reason: null,
    usage: { cost_usd: 2 },
    result: null,
    session_ref: null,
  } as const;
  await service.finished(host.id, contradiction);
  await service.finished(host.id, contradiction);
  expect(app.ctx.repos.costs.hold(queued.id)?.charged_micros).toBe(0);
  expect(app.ctx.repos.costs.incidents('fake').map((item) => item.kind)).toEqual([
    'conflicting_receipt',
  ]);
  const correction = {
    ...settlement,
    operation_id: newId(),
    correction: true,
    total_micros: 8_000_000,
    receipt_ref: 'invoice/charge-01',
  };
  expect((await submit({ ...correction, correction: false })).statusCode).toBe(409);
  expect((await submit(correction)).json().hold.charged_micros).toBe(8_000_000);
  expect((await submit(correction)).json().hold.charged_micros).toBe(8_000_000);
  expect(
    (
      await submit({
        ...correction,
        operation_id: newId(),
        expected_charged_micros: 8_000_000,
        total_micros: 9_000_000,
      })
    ).statusCode,
  ).toBe(409);
  expect(costBalance(app.ctx.repos, new Date(), project).charged_micros).toBe(8_000_000);
  expect(app.ctx.repos.costs.incidents('fake').map((i) => i.kind)).toContain('overrun');
});
