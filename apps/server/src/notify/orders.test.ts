import { afterEach, beforeEach, expect, test } from 'vitest';
import { idSchema, type Card } from '@runlane/shared';
import { defaultAutomationPolicy } from '@runlane/shared/automation';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import { notifierOf } from '../modules/notifications.ts';
import { tick } from '../automation/service.ts';
import { createDeliveryQueue } from './delivery.ts';
import { deferPush, orderNotices } from './orders.ts';

let h: RunHarness;
let owner: string;
beforeEach(async () => {
  h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
  owner = h.app.ctx.repos.users.list().find((u) => u.role === 'owner')!.id;
  const update = await h.app.inject({
    method: 'PUT',
    url: '/api/projects/demo/automation',
    cookies: h.cookies,
    payload: {
      ...defaultAutomationPolicy,
      // Without the standing order: there the agent first gets its question back.
      pickup: false,
      mode: 'pr',
      executor: 'fake',
      budget_usd: 2,
    },
  });
  expect(update.statusCode, update.body).toBe(200);
});
afterEach(async () => h.close());

function subscribe(id: string, daily: boolean) {
  const { repos } = h.app.ctx;
  repos.pushDevices.create({
    user_id: id,
    endpoint: 'https://example.invalid/' + id,
    p256dh: 'fake',
    auth: 'fake',
    label: 'local',
  });
  const from = new Date().getUTCHours();
  repos.notificationPrefs.set(id, {
    scope: 'all',
    events: {
      waiting: true,
      done: true,
      failed: true,
      daily,
      quiet: { from, until: (from + 2) % 24 },
    },
  });
}
function team(role: 'developer' | 'viewer') {
  const { repos } = h.app.ctx;
  const member = repos.users.create({
    name: role,
    email: role + '@example.invalid',
    role: 'member',
    password_hash: 'local',
  });
  const link = repos.access.members.create({
    user_id: member.id,
    project_id: repos.projects.findBySlug('demo')!.id,
    role,
  });
  subscribe(member.id, false);
  return { id: member.id, link: link.id };
}
const due = () => h.app.ctx.repos.notificationDeliveries.due('9999', 100);
async function run(card: Card, question?: string, failed = false) {
  const { ctx } = h.app;
  await h.api('POST', '/api/cards/' + card.id + '/automation', {
    action: 'start',
    policy_version: 1,
    version: 0,
    operation_id: 'start-' + card.id,
    updated_at: card.updated_at,
  });
  const host = h.host();
  const current = (await h.service.claim(host))!.run;
  await h.running(host, current);
  if (question) h.service.askUser(current.id, question);
  await h.finish(
    host,
    current,
    failed
      ? { status: 'failed', exit_reason: 'Local test failure', result: null }
      : { result: { completed: true, summary: 'Private findings' } },
  );
  for (let i = 0; i < 2; i++) {
    const order = ctx.repos.automation.byCard(card.id)!;
    if (order.due) ctx.repos.automation.update(order.id, { due: '2000' });
    tick(ctx);
  }
  await notifierOf(ctx).idle();
}
test('one routine digest survives repeat delivery and drops withdrawn completions before transport', async () => {
  const { ctx } = h.app;
  subscribe(owner, true);
  const notices = orderNotices(ctx, Date.now);
  const cards = [];
  for (const title of ['Private one', 'Private two']) {
    const card = await h.card({ kind: 'research', title });
    cards.push(card);
    await run(card);
    expect(notices.enqueue(card.id, [])).toBe(false);
  }
  expect(due()).toHaveLength(1);
  const [row] = due();
  expect(idSchema.safeParse(row?.id).success).toBe(true);
  expect(row?.alert_code).toMatch(/^order:digest:/);
  expect(row?.card_id).toBeNull();
  expect(row?.next_attempt_at).toMatch(/T08:00:00.000Z$/);
  expect(notices.message(row!)).toMatchObject({ body: 'Abgeschlossene Aufträge · 2', path: '/' });
  ctx.repos.cards.update(cards[0]!.id, { archived: true });
  expect(notices.message(row!)?.body).toBe('Abgeschlossene Aufträge · 1');
  const sent: string[] = [];
  const now = Date.parse(row!.next_attempt_at!);
  const queue = createDeliveryQueue(
    ctx,
    {
      render: notices.message,
      send: async (_, m) => {
        sent.push(m.body);
      },
    },
    { now: () => now, log: () => {} },
  );
  await Promise.all([queue.processDue(), queue.processDue()]);
  expect(sent).toEqual(['Abgeschlossene Aufträge · 1']);
  expect(due()).toEqual([]);
});
test('a pending decision targets the developer and owner, never a viewer. Recheck access after quiet hours', async () => {
  const { ctx } = h.app;
  subscribe(owner, true);
  const person = team('developer');
  team('viewer');
  const card = await h.card({
    kind: 'research',
    assignee: 'user:' + person.id,
    title: 'Private payroll',
  });
  await run(card, 'Welche Sprache soll der Bericht haben?');
  const notices = orderNotices(ctx, Date.now);
  expect(
    due()
      .map((r) => r.user_id)
      .sort(),
  ).toEqual([person.id, owner].sort());
  const row = due().find((r) => r.user_id === person.id)!;
  expect(row.attempts).toBe(0);
  expect(Date.parse(row.next_attempt_at!)).toBeGreaterThan(Date.now());
  expect(JSON.stringify(notices.message(row))).not.toMatch(/payroll|Sprache|DEMO|user:/);
  expect(notices.message(row)?.path).toBe('/inbox');
  expect(notices.enqueue(card.id, [])).toBe(false);
  ctx.repos.access.members.delete(person.link);
  expect(notices.message(row)).toBeNull();
  const sent: string[] = [];
  const queue = createDeliveryQueue(
    ctx,
    {
      render: notices.message,
      allowed: (r) => !!notices.message(r),
      deferUntil: (r, time) => deferPush(ctx, r, time),
      send: async (_, m, r) => {
        sent.push(r.user_id!);
        expect(m.body).not.toContain('Sprache');
      },
    },
    { now: () => Date.parse(row.next_attempt_at!), log: () => {} },
  );
  await queue.processDue();
  expect(sent).toEqual([owner]);
  expect(ctx.repos.notificationDeliveries.get(row.id)).toBeUndefined();
  expect(h.runsOf(card.id)).toHaveLength(1);
});
test('owner-only decisions and stale notices do not reveal content or grant permission', async () => {
  const { ctx } = h.app;
  subscribe(owner, true);
  const person = team('developer');
  const card = await h.card({ kind: 'research', assignee: 'user:' + person.id });
  await run(card, 'Darf ich das kostenpflichtige Abo aktivieren?');
  expect(due().map((r) => r.user_id)).toEqual([owner]);
  const notices = orderNotices(ctx, Date.now);
  const row = due()[0]!;
  expect(notices.message(row)?.body).not.toContain('Abo');
  const current = ctx.repos.automation.byCard(card.id)!;
  await h.api('POST', '/api/cards/' + card.id + '/automation', {
    action: 'revoke',
    policy_version: 1,
    version: current.intent.version,
    operation_id: 'stop',
  });
  expect(notices.message(row)).toBeNull();
});

test('a failed order stays separate from the digest, follows UTC quiet hours and honours opt-out', async () => {
  const { ctx } = h.app;
  subscribe(owner, true);
  const person = team('developer');
  const card = await h.card({
    kind: 'research',
    assignee: 'user:' + person.id,
    title: 'Private failure',
  });
  await run(card, undefined, true);
  expect(due().map((row) => row.user_id)).toEqual([owner]);
  const notice = due()[0]!;
  expect(idSchema.safeParse(notice.id).success).toBe(true);
  const notices = orderNotices(ctx, Date.now);
  expect(notice.alert_code).toMatch(/^order:risk:/);
  expect(notices.message(notice)).toEqual({
    title: 'Runlane · Dringende Prüfung erforderlich',
    body: 'Öffne Runlane für die aktuellen Details.',
    path: '/inbox',
  });
  const events = {
    done: true,
    waiting: true,
    failed: true,
    daily: true,
    quiet: { from: 22, until: 7 },
  };
  ctx.repos.notificationPrefs.set(owner, { scope: 'all', events });
  for (const hour of ['2026-03-31T23:59Z', '2026-04-01T04:30Z']) {
    expect(deferPush(ctx, notice, Date.parse(hour))).toBe(Date.parse('2026-04-01T07:00Z'));
  }
  expect(deferPush(ctx, notice, Date.parse('2026-04-01T07:00Z'))).toBeUndefined();
  ctx.repos.notificationPrefs.set(owner, { scope: 'off', events });
  expect(notices.message(notice)).toBeNull();
});
