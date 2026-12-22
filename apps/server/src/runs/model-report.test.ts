import { test, expect } from 'vitest';
import { modelReport, type Observation } from './model-report.ts';

const row = (id: number, model = 'base', cost = 3): Observation => ({
  run_id: 'r' + id,
  card_id: 'c' + id,
  kind: 'code',
  attempt: 1,
  labels: [],
  executor: 'demo',
  model,
  created: '2026-01-01T00:00:00Z',
  start: '2026-01-01T00:00:10Z',
  end: '2026-01-01T00:00:20Z',
  acceptedAt: '2026-01-01T01:00:00Z',
  status: 'succeeded',
  usage: { cost_usd: cost },
});

test('counts unsuccessful attempts and invalidates earlier acceptance', () => {
  const first = { ...row(1), status: 'failed', acceptedAt: null };
  const retry = { ...row(1), run_id: 'r2', attempt: 2 };
  const result = modelReport([first, retry, row(2)]);
  expect(result.summary[0]).toMatchObject({
    orders: 2,
    accepted: 2,
    cost_per_accepted: 4.5,
    first: 1,
    retries: 1,
  });
  expect(result.entries[0]).toMatchObject({ wait_s: 20, runtime_s: 20, failures: 1 });
  expect(modelReport([{ ...row(3), acceptedAt: '2025' }]).summary[0]?.cost_per_accepted).toBeNull();
  expect(modelReport([{ ...row(3), usage: null }]).summary[0]?.cost_per_accepted).toBeNull();
});
test('comparison requires twenty comparable cases, complete prices and no quality regression', () => {
  const sample = Array.from({ length: 40 }, (_, i) => (i < 20 ? row(i) : row(i, 'small', 1)));
  expect(modelReport(sample.slice(1)).comparisons).toHaveLength(0);
  expect(modelReport(sample).comparisons).toEqual([
    { executor: 'demo', kind: 'code', from: 'base', to: 'small' },
  ]);
  expect(modelReport(sample.map((o) => ({ ...o, labels: ['security'] }))).comparisons).toHaveLength(
    0,
  );
  sample[30]!.acceptedAt = null;
  expect(modelReport(sample).comparisons).toHaveLength(0);
  sample[30]!.acceptedAt = sample[0]!.acceptedAt;
  sample[30]!.usage = null;
  expect(modelReport(sample).comparisons).toHaveLength(0);
});
test('settled charges supersede reported usage, and an unresolved hold is not a price', () => {
  const unfinished = { ...row(1), settlement: 'uncertain', settledMicros: 500000 };
  expect(modelReport([unfinished]).summary[0]?.unknown).toEqual(1);
  expect(
    modelReport([{ ...unfinished, settlement: 'final' }]).summary[0]?.cost_per_accepted,
  ).toEqual(0.5);
});
