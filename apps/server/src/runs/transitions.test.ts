/** P4-1: a refused follow-up run leaves the question or approval open. */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(async () => {
  await h.close();
});

const plan = { kind: 'plan' as const, title: 'Plan', text: 'So geht es.', request: { hash: 'h1' } };

async function working() {
  const host = h.host();
  const card = await h.card();
  const { run } = await h.claim(host, card.id);
  await h.running(host, run);
  return { host, card, run };
}

/** A project that cannot run anything right now: the next `enqueue` is refused. */
const refuse = () => h.defaults({ execution_profile: 'isolated' });
const allow = () => h.defaults({});

describe('answering a parked question', () => {
  test('keeps the question open when the follow-up is refused', async () => {
    const { host, card, run } = await working();
    h.service.askUser(run.id, 'Welche Farbe?');
    await h.finish(host, run);
    refuse();

    const answer = await h.api('POST', `/api/runs/${run.id}/input`, { text: 'Blau' }, 422);
    expect(answer.error.code).toBe('execution.vm_unavailable');
    expect(h.runsOf(card.id).map((r) => r.status)).toEqual(['needs_input']);
    expect(h.comments(card.id)).not.toContain('Blau');

    allow();
    await h.api('POST', `/api/runs/${run.id}/input`, { text: 'Grün' });
    expect(h.runsOf(card.id).map((r) => r.status)).toEqual(['succeeded', 'queued']);
    expect(h.runsOf(card.id)[1]!.prompt).toContain('Grün');
  });

  test('an answer before the end of the turn does not fail the runner message', async () => {
    const { host, card, run } = await working();
    h.service.askUser(run.id, 'Welche Farbe?');
    await h.api('POST', `/api/runs/${run.id}/input`, { text: 'Blau' });
    refuse();

    await expect(h.finish(host, run)).resolves.toBeUndefined();
    expect(h.runsOf(card.id).map((r) => r.status)).toEqual(['needs_input']);
    expect(h.comments(card.id).join('\n')).toContain('kurzlebiger VM-Runner');
    expect(h.columnOf(card.id)).toBe('Wartet auf dich');
    expect(h.events(card.id).map((e) => e.type)).toContain('answer_rejected');

    allow();
    await h.api('POST', `/api/runs/${run.id}/input`, { text: 'Grün' });
    expect(h.runsOf(card.id).map((r) => r.status)).toEqual(['succeeded', 'queued']);
    expect(h.runsOf(card.id)[1]!.prompt).toContain('Antwort: Grün');
  });
});

describe('deciding an approval', () => {
  const decide = (id: string, hash: unknown, status: number) =>
    h.api('POST', `/api/approvals/${id}/decision`, { decision: 'approved', hash }, status);

  test('keeps the approval pending when the follow-up is refused', async () => {
    const { host, card, run } = await working();
    const approval = h.service.requestApproval(run.id, plan);
    await h.finish(host, run);
    refuse();

    const refused = await decide(approval.id, approval.request.hash, 422);
    expect(refused.error.code).toBe('execution.vm_unavailable');
    expect(h.app.ctx.repos.approvals.get(approval.id)!.status).toBe('pending');
    expect(h.runsOf(card.id).map((r) => r.status)).toEqual(['awaiting_approval']);
    expect(h.app.ctx.repos.auditLog.list().map((e) => e.action)).not.toContain(
      'approval.approved',
    );

    allow();
    await decide(approval.id, approval.request.hash, 200);
    expect(h.runsOf(card.id).map((r) => r.status)).toEqual(['succeeded', 'queued']);
  });

  test('a decision before the end of the turn reopens the approval instead of failing', async () => {
    const { host, card, run } = await working();
    const approval = h.service.requestApproval(run.id, plan);
    await decide(approval.id, approval.request.hash, 200);
    refuse();

    await expect(h.finish(host, run)).resolves.toBeUndefined();
    expect(h.app.ctx.repos.approvals.get(approval.id)!.status).toBe('pending');
    expect(h.runsOf(card.id).map((r) => r.status)).toEqual(['awaiting_approval']);
    expect(h.comments(card.id).join('\n')).toContain('Die Freigabe ist wieder offen');

    allow();
    await decide(approval.id, approval.request.hash, 200);
    expect(h.runsOf(card.id).map((r) => r.status)).toEqual(['succeeded', 'queued']);
  });

  test('publishes nothing about a rolled back decision', async () => {
    const { host, run } = await working();
    const approval = h.service.requestApproval(run.id, plan);
    await h.finish(host, run);
    refuse();
    const seen: string[] = [];
    h.app.ctx.events.subscribe({ send: (e) => seen.push(e.type), close: () => {} });
    await decide(approval.id, approval.request.hash, 422);
    expect(seen).toEqual([]);
  });
});
