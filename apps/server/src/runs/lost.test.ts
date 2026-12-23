/** P4-2: a lost connection is a notice first; giving up and late results. */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { loadConfig } from '../config.ts';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(async () => {
  await h.close();
});

const MIN = 60_000;

async function working() {
  const host = h.host(['claude-code']);
  const card = await h.card({ agent_config: { executor: 'claude-code' } });
  const { run } = await h.claim(host, card.id);
  await h.running(host, run);
  return { host, card, run };
}

const types = (cardId: string) => h.events(cardId).map((e) => e.type);

describe('silent runner', () => {
  test('keeps the run, marks it and takes it up again', async () => {
    const { host, card, run } = await working();
    await h.service.runnerSilent(host.id);
    h.service.sweep(Date.now() + 10 * MIN);
    expect(h.runsOf(card.id).map((r) => [r.id, r.status])).toEqual([[run.id, 'running']]);
    expect(types(card.id).filter((t) => t === 'connection_lost')).toHaveLength(1);
    expect(() => h.service.enqueue(card.id, { actor: 'system' })).toThrow(/schon ein Lauf/);

    expect(await h.service.reconcile(host.id, [run.id])).toEqual({ cancel: [] });
    expect(types(card.id)).toContain('connection_restored');
    await h.finish(host, run, {
      result: { summary: 'Fertig.', pr_url: 'https://github.com/example/demo/pull/1' },
    });
    expect(h.runsOf(card.id)[0]!.status).toBe('succeeded');
    expect(h.columnOf(card.id)).toBe('Review');
  });

  test('gives up after the grace and still takes over a later success', async () => {
    const { host, card, run } = await working();
    h.service.sweep(Date.now() + 29 * MIN);
    expect(h.runsOf(card.id)[0]!.status).toBe('running');
    h.service.sweep(Date.now() + 32 * MIN);
    expect(h.runsOf(card.id)[0]).toMatchObject({
      status: 'failed',
      exit_reason: 'external_unknown',
    });
    expect(h.comments(card.id).join(' ')).toContain('fehlgeschlagen');

    await h.finish(host, run, {
      result: { summary: 'Doch geschafft.', pr_url: 'https://github.com/example/demo/pull/2' },
    });
    expect(h.runsOf(card.id)).toHaveLength(1);
    expect(h.runsOf(card.id)[0]).toMatchObject({
      status: 'succeeded',
      exit_reason: null,
      result: { pr_url: 'https://github.com/example/demo/pull/2' },
    });
    expect(h.columnOf(card.id)).toBe('Review');
    expect(h.comments(card.id)).toContain('Doch geschafft.');
    const detail = await h.api('GET', `/api/cards/${card.id}`);
    expect(detail.external_pending).toEqual([]);
  });

  test('a follow-up run wins over the late result', async () => {
    const { host, card, run } = await working();
    h.service.sweep(Date.now() + 32 * MIN);
    const [open] = (await h.api('GET', `/api/cards/${card.id}`)).external_pending;
    await h.api('POST', `/api/cards/${card.id}/resolve-external`, {
      operation_id: open.id,
      performed: false,
      reason: 'geprüft, nichts passiert',
    });
    h.service.retry(run.id, 'system');
    await h.finish(host, run, { result: { summary: 'Zu spät.' } });
    expect(h.runsOf(card.id).map((r) => r.status)).toEqual(['failed', 'queued']);
    expect(h.comments(card.id)).not.toContain('Zu spät.');
  });

  test('another runner or epoch never takes a lost run over', async () => {
    const { host, card, run } = await working();
    h.service.sweep(Date.now() + 32 * MIN);
    await h.finish(h.host(['claude-code'], 'anderer'), run);
    await h.finish(host, { ...run, epoch: (run.epoch ?? 0) + 5 });
    expect(h.runsOf(card.id)[0]!.status).toBe('failed');
  });

  test('a restarted runner that no longer knows the run loses it at once', async () => {
    const { host, card } = await working();
    await h.service.reconcile(host.id, []);
    expect(h.runsOf(card.id)[0]!.status).toBe('failed');
  });
});

test('the grace is configurable within 2 to 720 minutes', () => {
  expect(loadConfig({}).runnerGraceMin).toBe(30);
  expect(loadConfig({ RUNLANE_RUNNER_GRACE_MIN: '5' }).runnerGraceMin).toBe(5);
  for (const value of ['1', '721', 'x'])
    expect(() => loadConfig({ RUNLANE_RUNNER_GRACE_MIN: value })).toThrow();
});
