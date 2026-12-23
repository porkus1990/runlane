/** P4-8: runs that only report tokens get an estimated cost, marked as such. */
import { newId } from '@runlane/db';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(async () => {
  await h.close();
});

test('tokens and the price table give an estimated cost', async () => {
  await h.api(
    'POST',
    '/api/automation/prices',
    {
      operation_id: newId(),
      provider: 'fake',
      model: 'fixture',
      valid_from: '2020-01-01T00:00:00.000Z',
      valid_until: null,
      units_per_rate: 1,
      input_rate_micros: 10,
      output_rate_micros: 20,
      tool_rate_micros: 0,
      minimum_micros: 0,
      currency: 'USD',
      fx: null,
    },
    201,
  );
  const host = h.host();
  const card = await h.card({ agent_config: { executor: 'fake', model: 'fixture' } });
  const { run } = await h.claim(host, card.id);
  await h.finish(host, run, { usage: { input_tokens: 100, output_tokens: 50 } });
  expect(h.runsOf(card.id)[0]!.usage).toMatchObject({ cost_usd: 0.002, cost_estimated: true });
});
