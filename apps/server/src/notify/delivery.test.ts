/** Delivery log, retries and dead letters (HA-4): fake clock, simulated channels, no real service. */
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';
import { BlockedTargetError } from '@runlane/providers';
import type { DeliveryRow } from '@runlane/db';
import { readDiagnostics } from '../diagnostics/report.ts';
import { createRetention } from '../retention/service.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { SendError, type ErrorCode } from './channels.ts';
import { backoffSeconds, createDeliveryQueue, type DeliveryHooks } from './delivery.ts';
import { createNotifier } from './service.ts';

const SECOND = 1000;
const DAY = 86_400_000;
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/** A clock the test moves by hand. */
function clock(start = Date.now()) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms), set: (ms: number) => (t = ms) };
}

const log = () => {};

/** Channel whose behaviour the test sets; records what was "sent". */
function channel() {
  const state: { error: ErrorCode | null; sent: string[] } = { error: null, sent: [] };
  const hooks: DeliveryHooks = {
    render: () => ({ title: 'Runlane: Test', body: 'KARTE-1: Titel', path: '/runs/x' }),
    send: async (name) => {
      if (state.error) throw new SendError('fest', state.error);
      state.sent.push(name);
    },
  };
  return { state, hooks };
}

async function setup(env: Record<string, string> = {}) {
  app = await createTestApp(env);
  await app.ready();
  return app.ctx;
}

const row = (ctx: Awaited<ReturnType<typeof setup>>, id: string) =>
  ctx.repos.notificationDeliveries.get(id)!;

describe('backoff schedule', () => {
  test('30 s, 2 min, 10 min, 1 h, 6 h with the default base', () => {
    expect([1, 2, 3, 4, 5].map((n) => backoffSeconds(n, 30))).toEqual([30, 120, 600, 3600, 21600]);
    // Beyond the table the last delay repeats.
    expect(backoffSeconds(9, 30)).toBe(21600);
  });
});

describe('delivery queue', () => {
  test('a successful send is logged as sent with one attempt', async () => {
    const ctx = await setup();
    const c = channel();
    const time = clock();
    const queue = createDeliveryQueue(ctx, c.hooks, { now: time.now, log });
    const [created] = queue.enqueue('done', ['ntfy'], { card_id: 'c1', run_id: 'r1' });
    expect(await queue.processDue()).toBe(1);
    expect(c.state.sent).toEqual(['ntfy']);
    expect(row(ctx, created!.id)).toMatchObject({
      status: 'sent',
      attempts: 1,
      next_attempt_at: null,
      last_error_code: null,
    });
    // Nothing is due any more.
    expect(await queue.processDue()).toBe(0);
  });

  test('transient errors retry with the backoff times and end dead after the last retry', async () => {
    const ctx = await setup();
    const c = channel();
    c.state.error = 'network';
    const time = clock();
    // Middle of the jitter range: factor exactly 1.
    const queue = createDeliveryQueue(ctx, c.hooks, { now: time.now, random: () => 0.5, log });
    const [created] = queue.enqueue('failed', ['email'], { card_id: 'c1', run_id: 'r1' });
    const start = time.now();

    const delays = [30, 120, 600, 3600, 21600];
    let at = start;
    for (const [index, seconds] of delays.entries()) {
      await queue.processDue();
      const current = row(ctx, created!.id);
      expect(current).toMatchObject({
        status: 'pending',
        attempts: index + 1,
        last_error_code: 'network',
      });
      at += seconds * SECOND;
      expect(Date.parse(current.next_attempt_at!)).toBe(at);
      // Not due yet one second before: nothing is sent.
      time.set(at - SECOND);
      expect(await queue.processDue()).toBe(0);
      time.set(at);
    }
    // The sixth attempt (first plus five retries) is the last one.
    await queue.processDue();
    expect(row(ctx, created!.id)).toMatchObject({
      status: 'dead',
      attempts: 6,
      next_attempt_at: null,
      last_error_code: 'network',
    });
    expect(c.state.sent).toEqual([]);
    const audit = ctx.repos.auditLog.list().filter((e) => e.action === 'notification.dead');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor: 'system',
      target: created!.id,
      details: { channel: 'email', event_kind: 'failed', code: 'network', attempts: 6 },
    });
    // No second audit entry and no more attempts for a dead row.
    time.advance(DAY);
    expect(await queue.processDue()).toBe(0);
  });

  test('jitter keeps the delay within plus/minus 20 percent', async () => {
    const ctx = await setup();
    const c = channel();
    c.state.error = 'http_5xx';
    const time = clock();
    for (const [random, factor] of [
      [0, 0.8],
      [1, 1.2],
    ] as const) {
      const queue = createDeliveryQueue(ctx, c.hooks, { now: time.now, random: () => random, log });
      const [created] = queue.enqueue('done', ['ntfy'], {});
      await queue.processDue();
      const wait = Date.parse(row(ctx, created!.id).next_attempt_at!) - time.now();
      expect(wait).toBeCloseTo(30 * SECOND * factor, -1);
    }
  });

  test.each(['http_429', 'http_5xx', 'smtp_temporary'] as const)('%s is retried', async (code) => {
    const ctx = await setup();
    const c = channel();
    c.state.error = code;
    const queue = createDeliveryQueue(ctx, c.hooks, { log });
    const [created] = queue.enqueue('done', ['ntfy'], {});
    await queue.processDue();
    expect(row(ctx, created!.id)).toMatchObject({ status: 'pending', last_error_code: code });
  });

  test.each([
    'http_4xx',
    'blocked_target',
    'invalid_target',
    'not_configured',
    'smtp_permanent',
  ] as const)('%s is permanent: one attempt, no retry, no dead-letter entry', async (code) => {
    const ctx = await setup();
    const c = channel();
    c.state.error = code;
    const time = clock();
    const queue = createDeliveryQueue(ctx, c.hooks, { now: time.now, log });
    const [created] = queue.enqueue('done', ['ntfy'], {});
    await queue.processDue();
    expect(row(ctx, created!.id)).toMatchObject({
      status: 'failed',
      attempts: 1,
      next_attempt_at: null,
      last_error_code: code,
    });
    time.advance(7 * DAY);
    expect(await queue.processDue()).toBe(0);
    expect(ctx.repos.auditLog.list().some((e) => e.action === 'notification.dead')).toBe(false);
  });

  test('a vanished card ends as failed with target_gone', async () => {
    const ctx = await setup();
    const c = channel();
    const hooks: DeliveryHooks = { ...c.hooks, render: () => null };
    const queue = createDeliveryQueue(ctx, hooks, { log });
    const [created] = queue.enqueue('done', ['ntfy'], { card_id: 'gone' });
    await queue.processDue();
    expect(row(ctx, created!.id)).toMatchObject({
      status: 'failed',
      last_error_code: 'target_gone',
    });
  });

  test('RUNLANE_NOTIFY_MAX_ATTEMPTS=0 turns a transient failure dead at once', async () => {
    const ctx = await setup({ RUNLANE_NOTIFY_MAX_ATTEMPTS: '0' });
    const c = channel();
    c.state.error = 'network';
    const queue = createDeliveryQueue(ctx, c.hooks, { log });
    const [created] = queue.enqueue('done', ['ntfy'], {});
    await queue.processDue();
    expect(row(ctx, created!.id)).toMatchObject({ status: 'dead', attempts: 1 });
  });

  test('RUNLANE_NOTIFY_RETRY_BASE_SECONDS scales the delays', async () => {
    const ctx = await setup({ RUNLANE_NOTIFY_RETRY_BASE_SECONDS: '10' });
    const c = channel();
    c.state.error = 'network';
    const time = clock();
    const queue = createDeliveryQueue(ctx, c.hooks, { now: time.now, random: () => 0.5, log });
    const [created] = queue.enqueue('done', ['ntfy'], {});
    await queue.processDue();
    expect(Date.parse(row(ctx, created!.id).next_attempt_at!) - time.now()).toBe(10 * SECOND);
  });

  test('invalid values of the variables are rejected at start', async () => {
    await expect(setup({ RUNLANE_NOTIFY_MAX_ATTEMPTS: '99' })).rejects.toThrow();
    await expect(setup({ RUNLANE_NOTIFY_RETRY_BASE_SECONDS: '0' })).rejects.toThrow();
  });

  test('a new instance (restart) continues the retries from the database', async () => {
    const ctx = await setup();
    const c = channel();
    c.state.error = 'http_5xx';
    const time = clock();
    const first = createDeliveryQueue(ctx, c.hooks, { now: time.now, random: () => 0.5, log });
    const [created] = first.enqueue('done', ['ntfy'], { card_id: 'c1' });
    await first.processDue();
    expect(row(ctx, created!.id).status).toBe('pending');

    // "Restart": nothing of the first instance survives except the rows.
    c.state.error = null;
    const second = createDeliveryQueue(ctx, c.hooks, { now: time.now, random: () => 0.5, log });
    expect(await second.processDue()).toBe(0);
    time.advance(30 * SECOND);
    expect(await second.processDue()).toBe(1);
    expect(row(ctx, created!.id)).toMatchObject({
      status: 'sent',
      attempts: 2,
      last_error_code: null,
    });
  });

  test('retry puts a dead or failed row back; sent and pending rows are not touched', async () => {
    const ctx = await setup({ RUNLANE_NOTIFY_MAX_ATTEMPTS: '0' });
    const c = channel();
    c.state.error = 'network';
    const queue = createDeliveryQueue(ctx, c.hooks, { log });
    const [dead] = queue.enqueue('done', ['ntfy'], {});
    await queue.processDue();
    expect(row(ctx, dead!.id).status).toBe('dead');
    c.state.error = null;
    expect(queue.retry(dead!.id)).toBe(true);
    expect(row(ctx, dead!.id)).toMatchObject({ status: 'pending', attempts: 0 });
    await queue.processDue();
    expect(row(ctx, dead!.id).status).toBe('sent');
    expect(queue.retry(dead!.id)).toBe(false);
  });

  test('two passes at the same time send a row only once', async () => {
    const ctx = await setup();
    const c = channel();
    const queue = createDeliveryQueue(ctx, c.hooks, { log });
    queue.enqueue('done', ['ntfy'], {});
    await Promise.all([queue.processDue(), queue.processDue()]);
    expect(c.state.sent).toEqual(['ntfy']);
  });
});

describe('log content', () => {
  test('rows hold fixed values and ids only, never texts, addresses or tokens', async () => {
    const SECRET_TITLE = 'GEHEIMER-KARTENTITEL';
    const sent: string[] = [];
    let fail = true;
    const fetcher = (async (url: string | URL | Request) => {
      if (fail) throw new Error(`down ${String(url)}`);
      sent.push(String(url));
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    app = await createTestApp(
      { RUNLANE_PUBLIC_URL: 'https://run.example.org' },
      undefined,
      fetcher,
    );
    const cookies = await loginOwner(app);
    const ctx = app.ctx;
    await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { slug: 'demo', name: 'Demo' },
    });
    const settings = await app.inject({
      method: 'PUT',
      url: '/api/notifications',
      cookies,
      payload: {
        events: { waiting: true, done: true, failed: true },
        ntfy: { enabled: true, url: 'https://ntfy.example.org', topic: 'geheimes-thema' },
        email: {
          enabled: false,
          host: '',
          port: 587,
          security: 'starttls',
          user: '',
          from: '',
          to: '',
        },
        ntfy_token: 'tk_geheimgeheimgeheim',
      },
    });
    expect(settings.statusCode).toBe(200);

    const project = ctx.repos.projects.list()[0]!;
    const column = ctx.repos.columns.listByProject(project.id)[0]!;
    const card = ctx.repos.cards.create({
      project_id: project.id,
      column_id: column.id,
      number: 7,
      title: SECRET_TITLE,
    } as never);
    const run = ctx.repos.runs.create({
      card_id: card.id,
      attempt: 1,
      status: 'failed',
      executor: 'fake',
      prompt: '',
    } as never);

    const time = clock();
    // A second notifier only for its queue: it never sees events, `enqueue` goes through `notify`.
    const notifier = createNotifier(ctx, log, { now: time.now, random: () => 0.5 });
    notifier.stop();
    ctx.events.publish({ type: 'run.updated', project_id: null, data: { run } });
    await notifier.idle();
    const firstRow = ctx.db.$client
      .prepare('SELECT * FROM notification_deliveries')
      .all() as DeliveryRow[];
    expect(firstRow.length).toBeGreaterThan(0);

    // Rows of the module notifier are due now; the failing fetcher classifies them as network.
    await notifier.processDue();
    fail = false;
    time.advance(60 * SECOND);
    await notifier.processDue();

    const dump = JSON.stringify(
      ctx.db.$client.prepare('SELECT * FROM notification_deliveries').all(),
    );
    expect(dump).toContain('"status":"sent"');
    for (const forbidden of [
      SECRET_TITLE,
      'DEMO-7',
      'geheimes-thema',
      'ntfy.example.org',
      'tk_geheim',
      'run.example.org',
    ]) {
      expect(dump).not.toContain(forbidden);
    }
    // The message itself is rebuilt from the references when it is finally sent.
    expect(sent).toContain('https://ntfy.example.org');
    const columns = (
      ctx.db.$client
        .prepare("SELECT name FROM pragma_table_info('notification_deliveries')")
        .all() as {
        name: string;
      }[]
    ).map((c) => c.name);
    expect(columns).toEqual([
      'id',
      'created_at',
      'updated_at',
      'channel',
      'event_kind',
      'status',
      'attempts',
      'next_attempt_at',
      'last_error_code',
      'card_id',
      'run_id',
      'approval_id',
      'alert_code',
      'user_id',
    ]);
  });

  test('real channels map errors to fixed codes', async () => {
    type Behavior = 'throw' | 'blocked' | 429 | 500 | 400;
    let behavior = 'throw' as Behavior;
    const fetcher = (async () => {
      if (behavior === 'throw') throw new TypeError('fetch failed');
      if (behavior === 'blocked') throw new BlockedTargetError('x');
      return new Response(null, { status: behavior });
    }) as typeof fetch;
    app = await createTestApp({}, undefined, fetcher);
    const cookies = await loginOwner(app);
    const ctx = app.ctx;
    await app.inject({
      method: 'PUT',
      url: '/api/notifications',
      cookies,
      payload: {
        events: { waiting: true, done: true, failed: true },
        ntfy: { enabled: true, url: 'https://ntfy.example.org', topic: 'x' },
        email: {
          enabled: false,
          host: '',
          port: 587,
          security: 'starttls',
          user: '',
          from: '',
          to: '',
        },
      },
    });
    const time = clock();
    const notifier = createNotifier(ctx, log, { now: time.now, random: () => 0.5 });
    notifier.stop();
    const expected: [Behavior, string, string][] = [
      ['throw', 'pending', 'network'],
      ['blocked', 'failed', 'blocked_target'],
      [429, 'pending', 'http_429'],
      [500, 'pending', 'http_5xx'],
      [400, 'failed', 'http_4xx'],
    ];
    for (const [value, status, code] of expected) {
      behavior = value;
      ctx.db.$client.prepare('DELETE FROM notification_deliveries').run();
      notifier.alert('backup_failed');
      await notifier.idle();
      const [stored] = ctx.db.$client
        .prepare('SELECT status, last_error_code FROM notification_deliveries')
        .all();
      expect(stored, String(value)).toEqual({ status, last_error_code: code });
    }
  });
});

describe('retention of the log', () => {
  const insert = (
    ctx: Awaited<ReturnType<typeof setup>>,
    status: 'sent' | 'failed' | 'dead' | 'pending',
    ageDays: number,
    now: number,
  ) => {
    const created = ctx.repos.notificationDeliveries.create({
      channel: 'ntfy',
      event_kind: 'done',
      next_attempt_at: new Date(now).toISOString(),
    });
    const at = new Date(now - ageDays * DAY).toISOString();
    ctx.db.$client
      .prepare(
        'UPDATE notification_deliveries SET status = ?, updated_at = ?, created_at = ? WHERE id = ?',
      )
      .run(status, at, at, created.id);
    return created.id;
  };
  const retention = (ctx: Awaited<ReturnType<typeof setup>>, now: number) =>
    createRetention(ctx, {
      now: () => now,
      sleep: async () => {},
      log: { error: () => {} },
    });

  test('sent rows go after 30 days, failed and dead after 90, pending never', async () => {
    const ctx = await setup();
    const now = Date.now();
    const keep = [
      insert(ctx, 'sent', 10, now),
      insert(ctx, 'dead', 40, now),
      insert(ctx, 'failed', 80, now),
      insert(ctx, 'pending', 400, now),
    ];
    const drop = [
      insert(ctx, 'sent', 31, now),
      insert(ctx, 'dead', 91, now),
      insert(ctx, 'failed', 120, now),
    ];
    const service = retention(ctx, now);
    expect(service.preview().notification_deliveries).toBe(3);
    const deleted = await service.run();
    expect(deleted.notification_deliveries).toBe(3);
    for (const id of drop) expect(ctx.repos.notificationDeliveries.get(id)).toBeUndefined();
    for (const id of keep) expect(ctx.repos.notificationDeliveries.get(id)).toBeDefined();
  });

  test('RUNLANE_RETENTION_NOTIFICATIONS_DAYS=0 keeps everything', async () => {
    const ctx = await setup({ RUNLANE_RETENTION_NOTIFICATIONS_DAYS: '0' });
    const now = Date.now();
    const id = insert(ctx, 'sent', 500, now);
    const deleted = await retention(ctx, now).run();
    expect(deleted.notification_deliveries).toBe(0);
    expect(ctx.repos.notificationDeliveries.get(id)).toBeDefined();
  });

  test('the period follows RUNLANE_RETENTION_NOTIFICATIONS_DAYS', async () => {
    const ctx = await setup({ RUNLANE_RETENTION_NOTIFICATIONS_DAYS: '5' });
    const now = Date.now();
    const gone = insert(ctx, 'sent', 6, now);
    const kept = insert(ctx, 'dead', 14, now);
    const goneDead = insert(ctx, 'dead', 16, now);
    await retention(ctx, now).run();
    expect(ctx.repos.notificationDeliveries.get(gone)).toBeUndefined();
    expect(ctx.repos.notificationDeliveries.get(kept)).toBeDefined();
    expect(ctx.repos.notificationDeliveries.get(goneDead)).toBeUndefined();
  });
});

describe('routes and diagnostics', () => {
  test('overview and retry are for the owner only; counts and codes, no content', async () => {
    const ctx = await setup();
    const cookies = await loginOwner(app!);
    const queue = createDeliveryQueue(ctx, channel().hooks, { log });
    const failing = channel();
    failing.state.error = 'network';
    ctx.config.notifyMaxAttempts = 0;
    const dying = createDeliveryQueue(ctx, failing.hooks, { log });
    const [okRow] = queue.enqueue('done', ['ntfy'], {});
    await queue.processDue();
    const [deadRow] = dying.enqueue('failed', ['email'], { card_id: 'c1' });
    await dying.processDue();

    const view = await app!.inject({
      method: 'GET',
      url: '/api/notifications/deliveries',
      cookies,
    });
    expect(view.statusCode).toBe(200);
    expect(view.json().last_24h).toMatchObject({ sent: 1, dead: 1 });
    expect(view.json().problems).toEqual([
      {
        id: deadRow!.id,
        created_at: expect.any(String),
        channel: 'email',
        event_kind: 'failed',
        status: 'dead',
        attempts: 1,
        error_code: 'network',
      },
    ]);

    const diagnostics = await readDiagnostics(ctx);
    expect(diagnostics.notices).toContain('notifications_failed');
    expect(diagnostics.notificationsFailed24h).toBe(1);

    const sentRetry = await app!.inject({
      method: 'POST',
      url: `/api/notifications/deliveries/${okRow!.id}/retry`,
      cookies,
    });
    expect(sentRetry.json().error.code).toBe('notifications.not_retryable');
    const missing = await app!.inject({
      method: 'POST',
      url: '/api/notifications/deliveries/unknown/retry',
      cookies,
    });
    expect(missing.statusCode).toBe(404);
    const retried = await app!.inject({
      method: 'POST',
      url: `/api/notifications/deliveries/${deadRow!.id}/retry`,
      cookies,
    });
    expect(retried.statusCode).toBe(200);
    expect(row(ctx, deadRow!.id).status).not.toBe('dead');
    expect(ctx.repos.auditLog.list().some((e) => e.action === 'notification.retried')).toBe(true);
  });

  test('tokens and anonymous callers are refused', async () => {
    const ctx = await setup();
    const cookies = await loginOwner(app!);
    const token = await app!.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies,
      payload: { name: 't', scopes: ['api:write'], confirm_global_write: true },
    });
    const bearer = { authorization: `Bearer ${token.json().token}` };
    const id = ctx.repos.notificationDeliveries.create({
      channel: 'ntfy',
      event_kind: 'done',
      next_attempt_at: new Date().toISOString(),
    }).id;
    for (const [method, url] of [
      ['GET', '/api/notifications/deliveries'],
      ['POST', `/api/notifications/deliveries/${id}/retry`],
    ] as const) {
      const viaToken = await app!.inject({ method, url, headers: bearer });
      // Session-only routes do not accept tokens at all.
      expect(viaToken.statusCode).toBe(401);
      const anonymous = await app!.inject({ method, url });
      expect(anonymous.statusCode).toBe(401);
    }
  });

  test('without problems the notice is absent', async () => {
    const ctx = await setup();
    const diagnostics = await readDiagnostics(ctx);
    expect(diagnostics.notices).not.toContain('notifications_failed');
  });
});
