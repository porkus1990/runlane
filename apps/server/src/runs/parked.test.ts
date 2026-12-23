/** Expiry of parked runs (HL-5), driven by a fake clock passed to `sweep`. */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';
import type { Run } from '@runlane/shared';
import { createApprovalService } from '../approvals/service.ts';
import { loadConfig } from '../config.ts';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { onParked, type ParkedNotice } from './parked.ts';
import { runService, RunService } from './service.ts';

const DAY = 24 * 3_600_000;
let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function setup(env: Record<string, string> = {}) {
  app = await createTestApp({ RUNLANE_PARKED_DAYS: '3', ...env });
  await app.ready();
  const { ctx } = app;
  const cookies = await loginOwner(app);
  await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies,
    payload: { slug: 'demo', name: 'Demo' },
  });
  const project = ctx.repos.projects.list()[0]!;
  const column = ctx.repos.columns.listByProject(project.id)[0]!;
  const notices: ParkedNotice[] = [];
  onParked(ctx, (notice) => notices.push(notice));
  const park = (kind: 'question' | 'approval') => {
    const card = ctx.repos.cards.create({
      project_id: project.id,
      column_id: column.id,
      number: Math.floor(Math.random() * 1e9),
      title: 'Wartende Karte',
    } as never);
    const run = ctx.repos.runs.create({
      card_id: card.id,
      attempt: 1,
      status: 'running',
      executor: 'fake',
      prompt: '',
    } as never);
    const service = runService(ctx);
    if (kind === 'question') service.askUser(run.id, 'Wie weiter?');
    else {
      service.requestApproval(run.id, {
        kind: 'send',
        title: 'senden',
        text: 'Text',
        request: { tool: 'x.send', hash: randomUUID(), input: {} },
      });
    }
    return { card, run: service.get(run.id), service };
  };
  return { ctx, notices, park };
}

const parkedSince = (run: Run) => Date.parse(run.updated_at);

describe('parked runs expire', () => {
  test.each(['question', 'approval'] as const)('a %s run ends after the deadline', async (kind) => {
    const { ctx, park, notices } = await setup();
    const { card, run, service } = park(kind);
    expect(run.status).toBe(kind === 'question' ? 'needs_input' : 'awaiting_approval');
    service.sweep(parkedSince(run) + 3 * DAY - 25 * 3_600_000);
    expect(service.get(run.id).status).toBe(run.status);
    service.sweep(parkedSince(run) + 3 * DAY + 1000);
    const ended = service.get(run.id);
    expect(ended).toMatchObject({ status: 'cancelled', exit_reason: 'parked_expired' });
    expect(
      ctx.repos.auditLog
        .list()
        .some((e) => e.action === 'run.parked_expired' && e.target === run.id),
    ).toBe(true);
    expect(
      ctx.repos.cardComments.listByCard(card.id).some((c) => c.body.includes('wurde beendet')),
    ).toBe(true);
    expect(notices.filter((n) => n.type === 'expired')).toHaveLength(1);
    // Nothing more happens on later sweeps.
    service.sweep(parkedSince(run) + 4 * DAY);
    expect(notices.filter((n) => n.type === 'expired')).toHaveLength(1);
  });

  test('the card is free again and can be started', async () => {
    const { park } = await setup();
    const { card, run, service } = park('question');
    expect(service.openRun(card.id)?.id).toBe(run.id);
    service.sweep(parkedSince(run) + 4 * DAY);
    expect(service.openRun(card.id)).toBeUndefined();
    expect(() => service.answer(run.id, 'zu spät', 'system')).toThrow();
    const next = service.enqueue(card.id, { actor: 'system' } as never);
    expect(next.status).toBe('queued');
  });

  test('the warning comes exactly once, one day before', async () => {
    const { ctx, park, notices } = await setup();
    const { card, run, service } = park('question');
    service.sweep(parkedSince(run) + 1 * DAY);
    expect(notices).toHaveLength(0);
    service.sweep(parkedSince(run) + 2 * DAY + 3_600_000);
    service.sweep(parkedSince(run) + 2 * DAY + 2 * 3_600_000);
    expect(notices.map((n) => n.type)).toEqual(['warning']);
    expect(service.get(run.id).status).toBe('needs_input');
    expect(
      ctx.repos.cardComments
        .listByCard(card.id)
        .filter((c) => c.body.includes('läuft in etwa einem Tag ab')),
    ).toHaveLength(1);
  });

  test('0 means never', async () => {
    const { park, notices } = await setup({ RUNLANE_PARKED_DAYS: '0' });
    const { run, service } = park('approval');
    service.sweep(parkedSince(run) + 400 * DAY);
    expect(service.get(run.id).status).toBe('awaiting_approval');
    expect(notices).toHaveLength(0);
  });

  test('a pending approval is closed as expired', async () => {
    const { ctx, park } = await setup();
    const { run, service } = park('approval');
    const approval = ctx.repos.approvals.listPending()[0]!;
    service.sweep(parkedSince(run) + 4 * DAY);
    expect(createApprovalService(ctx).get(approval.id).status).toBe('expired');
    expect(ctx.repos.approvals.listPending()).toHaveLength(0);
    expect(
      service.events(run.id).some((e) => e.type === 'approval' && e.payload.status === 'expired'),
    ).toBe(true);
  });

  test('a restart in the middle of the wait keeps the deadline and the warning', async () => {
    const { ctx, park, notices } = await setup();
    const { run, service } = park('question');
    service.sweep(parkedSince(run) + 2 * DAY + 3_600_000);
    expect(notices).toHaveLength(1);
    // A new service instance has no memory of the old one.
    const fresh = new RunService(ctx);
    fresh.sweep(parkedSince(run) + 2 * DAY + 4 * 3_600_000);
    expect(notices).toHaveLength(1);
    fresh.sweep(parkedSince(run) + 3 * DAY + 1000);
    expect(fresh.get(run.id)).toMatchObject({ status: 'cancelled', exit_reason: 'parked_expired' });
  });

  test('the setting is validated', () => {
    expect(loadConfig({}).parkedDays).toBe(14);
    expect(loadConfig({ RUNLANE_PARKED_DAYS: '365' }).parkedDays).toBe(365);
    expect(loadConfig({ RUNLANE_PARKED_DAYS: '0' }).parkedDays).toBe(0);
    expect(() => loadConfig({ RUNLANE_PARKED_DAYS: '366' })).toThrow();
    expect(() => loadConfig({ RUNLANE_PARKED_DAYS: '-1' })).toThrow();
    expect(() => loadConfig({ RUNLANE_PARKED_DAYS: 'x' })).toThrow();
  });
});
