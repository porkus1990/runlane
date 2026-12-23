/** P1-4: the project's daily budget also holds its queue without the strict mode. */
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(async () => {
  await h.close();
});

test('a spent project budget keeps the next run queued with its own reason', async () => {
  h.defaults({ daily_budget_micros: 1_000_000, budget_timezone: 'Europe/Berlin' });
  const host = h.host();
  const first = await h.card();
  const { run } = await h.claim(host, first.id);
  await h.running(host, run);
  await h.finish(host, run, { usage: { cost_usd: 1.5 } });

  const second = await h.card({ title: 'Zweite' });
  h.service.enqueue(second.id, { actor: 'system' });
  expect(await h.service.claim(host)).toBeNull();
  expect(h.runsOf(second.id)[0]!.status).toBe('queued');
  const workspace = await h.api('GET', '/api/workspace');
  expect(workspace.cards.find((c: { id: string }) => c.id === second.id).queueReason).toBe(
    'project_budget',
  );

  h.defaults({ daily_budget_micros: 5_000_000 });
  expect(await h.service.claim(host)).not.toBeNull();
});
