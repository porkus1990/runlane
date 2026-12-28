/** P4-3: what may be repeated on its own depends on how far the run got. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runnerHub } from '../runners/hub.ts';
import { reserveExternal } from './external.ts';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import type { RunFinishedMessage } from '../runners/dispatcher.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
  h.service.random = () => 0.5;
});
afterEach(async () => {
  await h.close();
});

const PAST = '2000-01-01T00:00:00.000Z';

async function run(patch: Partial<RunFinishedMessage>, card: object = {}) {
  const host = h.host(['claude-code'], 'host-' + Math.random());
  const created = await h.card({ agent_config: { executor: 'claude-code' }, ...card });
  const assigned = await h.claim(host, created.id);
  await h.finish(host, assigned.run, { status: 'failed', result: null, ...patch });
  return { host, card: created, run: assigned.run };
}

const pending = async (id: string) =>
  (await h.api('GET', `/api/cards/${id}`)).external_pending.length;

describe('failures before anything ran', () => {
  test('are repeated with a growing wait, three times, outside the daily limit', async () => {
    const { host, card } = await run({ exit_reason: 'prepare_failed', phase: 'prepare' });
    expect(await pending(card.id)).toBe(0);
    const waits: number[] = [];
    for (let attempt = 2; attempt <= 4; attempt++) {
      const next = h.runsOf(card.id)[attempt - 1]!;
      expect(next.status).toBe('queued');
      waits.push(Date.parse(next.not_before!) - Date.now());
      h.app.ctx.repos.runs.update(next.id, { not_before: PAST });
      const assigned = (await h.service.claim(host))!;
      await h.finish(host, assigned.run, {
        status: 'failed',
        exit_reason: 'prepare_failed',
        phase: 'prepare',
        result: null,
      });
    }
    expect(waits[1]!).toBeGreaterThan(waits[0]!);
    expect(waits[2]!).toBeGreaterThan(waits[1]!);
    expect(h.runsOf(card.id)).toHaveLength(4);
    // The automatic repeats did not use up the card's runs of the day.
    expect(() => h.service.enqueue(card.id, { actor: 'system' })).not.toThrow();
  });

  test('a configuration error is neither repeated nor an open external action', async () => {
    // Tools are checked after the setup command, i.e. past `prepare`.
    const { card } = await run({ exit_reason: 'missing_tools', phase: 'agent' });
    expect(h.runsOf(card.id)).toHaveLength(1);
    expect(await pending(card.id)).toBe(0);
    expect(h.comments(card.id).join(' ')).toContain('Pflichtwerkzeuge');
  });

  test('after the agent started, or from an older runner, the run has to be checked', async () => {
    for (const patch of [
      { exit_reason: 'prepare_failed', phase: 'agent' as const },
      { exit_reason: 'prepare_failed' },
    ]) {
      const { card } = await run(patch);
      expect(h.runsOf(card.id)).toHaveLength(1);
      expect(await pending(card.id)).toBe(1);
    }
  });
});

describe('usage limit', () => {
  const reset = () => new Date(Date.now() + 3_600_000).toISOString();

  test('continues on its own after the reset when the agent had no shell', async () => {
    const retry_at = reset();
    const { card } = await run(
      { exit_reason: 'usage_limit', phase: 'agent', retry_at },
      { kind: 'research' },
    );
    expect(h.runsOf(card.id).map((r) => [r.status, r.not_before !== null])).toEqual([
      ['failed', false],
      ['queued', true],
    ]);
    const next = h.runsOf(card.id)[1]!;
    expect(Math.abs(Date.parse(next.not_before!) - Date.parse(retry_at))).toBeLessThan(5000);
    expect(await pending(card.id)).toBe(0);
  });

  test('waits for the user when something may have been published', async () => {
    const retry_at = reset();
    const { card, run: first } = await run({
      exit_reason: 'usage_limit',
      phase: 'agent',
      retry_at,
    });
    expect(h.runsOf(card.id)).toHaveLength(1);
    const detail = await h.api('GET', `/api/cards/${card.id}`);
    await h.api('POST', `/api/cards/${card.id}/resolve-external`, {
      operation_id: detail.external_pending[0].id,
      performed: false,
      reason: 'geprüft, nichts veröffentlicht',
    });
    expect(h.service.retry(first.id, 'system').not_before).toBe(retry_at);
  });

  const refused = {
    exit_reason: 'usage_limit',
    phase: 'agent' as const,
    usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0 },
  };
  const inDays = () => new Date(Date.now() + 4 * 86_400_000).toISOString();

  test('a refused first request leaves nothing to check; another model starts at once', async () => {
    const retry_at = inDays();
    const { card, run: first } = await run({ ...refused, retry_at });
    expect(await pending(card.id)).toBe(0);
    // Days away: no run is planned that would block the card until then.
    expect(h.runsOf(card.id)).toHaveLength(1);
    await h.api('PATCH', `/api/cards/${card.id}`, {
      agent_config: { executor: 'claude-code', model: 'opus' },
    });
    expect(h.service.retry(first.id, 'system')).toMatchObject({ model: 'opus', not_before: null });
  });

  test('the same model still waits for its reset', async () => {
    const retry_at = inDays();
    const { run: first } = await run({ ...refused, retry_at });
    expect(h.service.retry(first.id, 'system').not_before).toBe(retry_at);
  });
});

describe('starting again by hand', () => {
  const start = (card: { id: string }) => h.api('POST', `/api/cards/${card.id}/runs`, {}, 201);

  test('the owner cancels, changes the card and starts: it just runs', async () => {
    const host = h.host(['claude-code'], 'host-cancel');
    const card = await h.card({ agent_config: { executor: 'claude-code' } });
    const { run: first } = await h.claim(host, card.id);
    await h.api('POST', `/api/runs/${first.id}/cancel`);
    await h.finish(host, first, { status: 'cancelled', exit_reason: 'cancelled', result: null });
    expect(await pending(card.id)).toBe(1);

    const next = (await start(card)).run;
    expect(await pending(card.id)).toBe(0);
    expect((await h.service.claim(host))!.run.id).toBe(next.id);
    const audit = h.app.ctx.repos.auditLog.list().filter((e) => e.action === 'external.resolved');
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actor).toMatch(/^user:/);
  });

  test('while the runner still stops, the new run waits for the end of the old one', async () => {
    const host = h.host(['claude-code'], 'host-stop');
    const card = await h.card({ agent_config: { executor: 'claude-code' } });
    const { run: first } = await h.claim(host, card.id);
    await h.api('POST', `/api/runs/${first.id}/cancel`);
    const assigned = vi.spyOn(runnerHub(h.app.ctx), 'hasAssignedRun').mockReturnValue(true);
    const next = (await start(card)).run;
    expect(await h.service.claim(host)).toBeNull();
    assigned.mockRestore();
    await h.finish(host, first, { status: 'cancelled', exit_reason: 'cancelled', result: null });
    expect(await pending(card.id)).toBe(0);
    expect((await h.service.claim(host))!.run.id).toBe(next.id);
  });

  test('a plugin call with an unknown outcome still needs its answer', async () => {
    const host = h.host(['claude-code'], 'host-mail');
    const card = await h.card({ agent_config: { executor: 'claude-code' } });
    const { run: first } = await h.claim(host, card.id);
    reserveExternal(h.app.ctx, first.id, 'gmail.send', 'mail-1');
    await h.finish(host, first, { status: 'failed', exit_reason: 'executor_error', result: null });
    await h.api('POST', `/api/cards/${card.id}/runs`, {}, 409);
    expect(h.runsOf(card.id)).toHaveLength(1);
  });
});
