/**
 * Webhook entry of the sync (SY-5): genuine deliveries schedule exactly one pull, replays and bursts do not add runs,
 * every refusal looks the same, the secret never leaves the vault, and nothing of the body is applied.
 */
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { syncMappingSchema } from '@runlane/shared';
import { createFakeConnector, FakeSystem, type Connector } from '@runlane/sync-sdk';
import { readDiagnostics } from '../diagnostics/report.ts';
import { syncEngineOf } from '../modules/sync-engine.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { setConnectorResolver } from './engine/resolver.ts';
import { renderWebhookMetrics, REJECTED_NOTICE_THRESHOLD, SyncWebhooks } from './webhooks.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let system: FakeSystem;
let boardId: string;
let projectId: string;
let linkId: string;
/** Lets a test change what the connector says (capabilities, boardIds). */
let wrap: (connector: Connector) => Connector = (connector) => connector;

const sign = (secret: string, body: string) =>
  createHmac('sha256', secret).update(body).digest('hex');
const mapping = syncMappingSchema.parse({
  status_field: 'status',
  statuses: [{ external: 'open', target: { role: 'todo' } }],
  fields: [{ external: 'title', target: { field: 'title' } }],
});

beforeEach(async () => {
  app = await createTestApp();
  cookies = await loginOwner(app);
  system = new FakeSystem();
  wrap = (connector) => connector;
  setConnectorResolver(app.ctx, (name) =>
    name === 'fake' ? { create: (config) => wrap(createFakeConnector(system, config)) } : undefined,
  );
  [boardId] = system.seedBoards(1) as [string];
  system.createItem(system.boards.get(boardId)!, { title: 'From system', status: 'open' });
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies,
    payload: { slug: 'hooks', name: 'hooks' },
  });
  projectId = created.json().project.id as string;
  const source = app.ctx.repos.syncSources.create({
    connector: 'fake',
    name: 'fake',
    config: { pageSize: 50 },
    schedule: null,
    connection_id: app.ctx.connections.create(
      { type: 'fake', name: 'fake', config: {}, secret: 'fake-token-for-tests' },
      'test',
    ).id,
  });
  const board = app.ctx.repos.syncBoards.upsertDiscovered(
    source.id,
    { external_board_id: boardId, name: boardId },
    new Date().toISOString(),
    'linked',
  ).row;
  linkId = app.ctx.repos.syncLinks.create({
    source_id: source.id,
    board_id: board.id,
    project_id: projectId,
    mapping,
    conflict_rule: 'manual',
  }).id;
});
afterEach(async () => {
  vi.useRealTimers();
  await syncEngineOf(app.ctx)?.idle();
  await app.close();
});

async function enable(): Promise<{ secret: string; url: string }> {
  const response = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/sync-links/${linkId}/webhook-secret`,
    cookies,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
}

function deliver(
  secret: string,
  body = '{"fake":1}',
  headers: Record<string, string> = {},
  link = linkId,
  url = `/api/sync/hooks/${link}`,
) {
  return app.inject({
    method: 'POST',
    url,
    headers: {
      'content-type': 'application/json',
      'x-fake-signature': sign(secret, body),
      ...headers,
    },
    payload: body,
  });
}

const runsOf = () => app.ctx.repos.syncRuns.pageByLink(linkId, null, 50);
const withoutRequestId = (body: string) => body.replace(/"request_id":"[^"]*"/, '');

describe('route', () => {
  test('a genuine delivery plans exactly one pull, also under /api/v1, without a session', async () => {
    const { secret, url } = await enable();
    expect(url.endsWith(`/api/v1/sync/hooks/${linkId}`)).toBe(true);
    const response = await deliver(
      secret,
      '{"fake":1}',
      {},
      linkId,
      `/api/v1/sync/hooks/${linkId}`,
    );
    expect(response.statusCode, response.body).toBe(202);
    expect(response.json()).toEqual({ accepted: true });
    expect(response.headers['deprecation']).toBeUndefined();
    await syncEngineOf(app.ctx)!.idle();
    expect(runsOf()).toHaveLength(1);
    expect(runsOf()[0]!.kind).toBe('pull');
    // Bursts after it are merged: still one run now.
    for (let n = 0; n < 3; n += 1) expect((await deliver(secret)).statusCode).toBe(202);
    await syncEngineOf(app.ctx)!.idle();
    expect(runsOf()).toHaveLength(1);
  });

  test('nothing of the body is applied: only the pull brings data', async () => {
    const { secret } = await enable();
    const body = JSON.stringify({ fake: 1, title: 'INJECTED', card: { title: 'INJECTED' } });
    expect((await deliver(secret, body)).statusCode).toBe(202);
    await syncEngineOf(app.ctx)!.idle();
    const titles = app.ctx.repos.cards.search({ project_id: projectId }).map((card) => card.title);
    expect(titles).toEqual(['From system']);
  });

  test('bad signature, unknown link, disabled, paused and no capability look the same', async () => {
    const answers: { status: number; body: string }[] = [];
    const take = async (promise: ReturnType<typeof deliver>) => {
      const response = await promise;
      answers.push({ status: response.statusCode, body: withoutRequestId(response.body) });
    };
    // Disabled: no secret yet.
    await take(deliver('whatever'));
    const { secret } = await enable();
    await take(deliver('wrong-secret'));
    await take(deliver(secret, '{"fake":1}', { 'x-fake-signature': '' }));
    await take(deliver(secret, '{"fake":1}', {}, 'does-not-exist'));
    app.ctx.repos.syncLinks.update(linkId, { status: 'paused' });
    await take(deliver(secret));
    app.ctx.repos.syncLinks.update(linkId, { status: 'active' });
    wrap = (connector) => ({
      ...connector,
      verifyWebhook: undefined,
      describe: () => ({
        ...connector.describe(),
        capabilities: connector.describe().capabilities.filter((c) => c !== 'webhook'),
      }),
    });
    await take(deliver(secret));
    expect(answers).toHaveLength(6);
    for (const answer of answers) expect(answer).toEqual({ status: 404, body: answers[0]!.body });
    await syncEngineOf(app.ctx)!.idle();
    expect(runsOf()).toHaveLength(0);
  });

  test('the body limit is one MiB', async () => {
    const { secret } = await enable();
    const big = `{"fake":"${'x'.repeat(1024 * 1024)}"}`;
    const response = await deliver(secret, big);
    expect(response.statusCode).toBe(413);
    await syncEngineOf(app.ctx)!.idle();
    expect(runsOf()).toHaveLength(0);
  });

  test('boards named by the payload that are not this link are ignored', async () => {
    const { secret } = await enable();
    wrap = (connector) => ({
      ...connector,
      verifyWebhook: async (request, ctx) => ({
        ...(await connector.verifyWebhook!(request, ctx)),
        boardIds: ['some-other-board'],
      }),
    });
    expect((await deliver(secret)).statusCode).toBe(202);
    await syncEngineOf(app.ctx)!.idle();
    expect(runsOf()).toHaveLength(0);
  });
});

describe('secret', () => {
  test('shown once, renewed on request, never in the database or in answers', async () => {
    const first = await enable();
    const second = await enable();
    expect(second.secret).not.toBe(first.secret);
    // The old secret no longer works, the new one does.
    expect((await deliver(first.secret)).statusCode).toBe(404);
    expect((await deliver(second.secret)).statusCode).toBe(202);
    await syncEngineOf(app.ctx)!.idle();

    const dump = JSON.stringify(
      app.ctx.db.$client
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all()
        .flatMap((table) =>
          app.ctx.db.$client.prepare(`SELECT * FROM "${(table as { name: string }).name}"`).all(),
        ),
    );
    for (const secret of [first.secret, second.secret]) expect(dump).not.toContain(secret);
    const list = await app.inject({ method: 'GET', url: '/api/connections', cookies });
    const link = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/sync-links/${linkId}`,
      cookies,
    });
    for (const secret of [first.secret, second.secret]) {
      expect(list.body).not.toContain(secret);
      expect(link.body).not.toContain(secret);
    }
  });

  test('removing it disables the webhook; a connector without webhook cannot get one', async () => {
    const { secret } = await enable();
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}/sync-links/${linkId}/webhook-secret`,
      cookies,
    });
    expect(removed.statusCode).toBe(204);
    expect((await deliver(secret)).statusCode).toBe(404);

    wrap = (connector) => ({
      ...connector,
      verifyWebhook: undefined,
      describe: () => ({ ...connector.describe(), capabilities: ['pull'] }),
    });
    const refused = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/sync-links/${linkId}/webhook-secret`,
      cookies,
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe('sync.webhook_unsupported');
  });

  test('deleting the link removes its webhook connection and secret (no orphan)', async () => {
    await enable();
    const webhooks = () => app.ctx.repos.connections.listByType('sync_webhook');
    expect(webhooks()).toHaveLength(1);
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/projects/${projectId}/sync-links/${linkId}`,
      cookies,
    });
    expect(removed.statusCode).toBe(204);
    expect(webhooks()).toEqual([]);
  });

  test('deleting the source removes the webhook connections of its links', async () => {
    await enable();
    const link = app.ctx.repos.syncLinks.get(linkId)!;
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/sync/sources/${link.source_id}`,
      cookies,
    });
    expect(removed.statusCode).toBe(204);
    expect(app.ctx.repos.connections.listByType('sync_webhook')).toEqual([]);
  });

  test('creating the secret needs a login', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/sync-links/${linkId}/webhook-secret`,
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('replay cache and throttle', () => {
  let triggered: string[];
  let clock: number;
  let service: SyncWebhooks;

  async function setup(throttleMs: number) {
    const { secret } = await enable();
    triggered = [];
    clock = Date.UTC(2026, 0, 1);
    service = new SyncWebhooks(app.ctx, {
      trigger: (id) => triggered.push(id),
      resolveConnector: (name) =>
        name === 'fake' ? { create: (config) => createFakeConnector(system, config) } : undefined,
      now: () => clock,
      throttleMs,
    });
    const send = (delivery: string | null, key = secret) => {
      const body = '{"fake":1}';
      return service.receive(linkId, {
        headers: {
          'x-fake-signature': sign(key, body),
          ...(delivery ? { 'x-fake-delivery': delivery } : {}),
        },
        body,
      });
    };
    return { secret, send };
  }

  test('the same delivery id plans no further run', async () => {
    const { send } = await setup(0);
    expect(await send('d1')).toBe('accepted');
    expect(await send('d1')).toBe('replay');
    expect(await send('d2')).toBe('accepted');
    expect(triggered).toEqual([linkId, linkId]);
  });

  test('delivery ids are forgotten after 24 hours and kept at most 1000 per link', async () => {
    const { send } = await setup(0);
    expect(await send('old')).toBe('accepted');
    clock += 24 * 60 * 60_000 + 1;
    expect(await send('old')).toBe('accepted');
    for (let n = 0; n < 1000; n += 1) await send(`id-${n}`);
    // 'old' was pushed out by the bound.
    expect(await send('old')).toBe('accepted');
    expect(await send('id-999')).toBe('replay');
  });

  test('a replay needs a valid signature, so refused calls fill nothing', async () => {
    const { send } = await setup(0);
    await expect(send('d1', 'wrong')).rejects.toMatchObject({ statusCode: 404 });
    expect(await send('d1')).toBe('accepted');
  });

  test('a burst inside the window becomes one run when the window ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { send } = await setup(10_000);
    expect(await send(null)).toBe('accepted');
    expect(triggered).toHaveLength(1);
    for (let n = 0; n < 5; n += 1) expect(await send(null)).toBe('throttled');
    expect(triggered).toHaveLength(1);
    clock += 10_000;
    vi.advanceTimersByTime(10_000);
    expect(triggered).toHaveLength(2);
    vi.advanceTimersByTime(60_000);
    expect(triggered).toHaveLength(2);
    // After the window the next delivery runs at once again.
    clock += 10_000;
    expect(await send(null)).toBe('accepted');
    expect(triggered).toHaveLength(3);
  });
});

describe('observability', () => {
  test('metrics count results with fixed labels only', async () => {
    const { secret } = await enable();
    await deliver(secret);
    await deliver('wrong');
    await deliver(secret, '{"fake":1}', {}, 'nope');
    await syncEngineOf(app.ctx)!.idle();
    const text = renderWebhookMetrics(app.ctx);
    expect(text).toContain('runlane_sync_webhooks_total{result="accepted"} 1');
    expect(text).toContain('runlane_sync_webhooks_total{result="rejected"} 1');
    expect(text).toContain('runlane_sync_webhooks_total{result="not_found"} 1');
    expect(text).not.toContain(linkId);
    expect(text).not.toContain(secret);
  });

  test('many refused signatures raise the diagnostics notice, a few do not', async () => {
    await enable();
    for (let n = 0; n < REJECTED_NOTICE_THRESHOLD - 1; n += 1) await deliver('wrong');
    expect((await readDiagnostics(app.ctx)).notices).not.toContain('sync_webhook_rejected');
    await deliver('wrong');
    expect((await readDiagnostics(app.ctx)).notices).toContain('sync_webhook_rejected');
  });

  test('no audit entry per delivery, only for creating the secret', async () => {
    const { secret } = await enable();
    const count = () => app.ctx.repos.auditLog.list().length;
    const before = count();
    await deliver(secret);
    await deliver('wrong');
    await deliver(secret);
    await syncEngineOf(app.ctx)!.idle();
    const entries = app.ctx.repos.auditLog.list();
    // A run may write its own entries; deliveries must not.
    expect(entries.filter((e) => e.action.includes('webhook') && e.target !== linkId)).toEqual([]);
    expect(entries.filter((e) => e.action === 'sync.webhook_secret_created')).toHaveLength(1);
    expect(before).toBeGreaterThan(0);
  });
});
