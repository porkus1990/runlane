// Pure functions of the load test script (HT-3): no server is started.
import { describe, expect, it } from 'vitest';
import {
  evaluate,
  parseArgs,
  parseMetric,
  percentile,
  renderMarkdown,
  sampleReport,
  summarise,
  summariseSync,
} from './load-test.mjs';

describe('load test helpers', () => {
  it('computes nearest-rank percentiles', () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect([50, 95, 99].map((p) => percentile(values, p))).toEqual([50, 95, 99]);
    expect(percentile([9], 50)).toBe(9);
    expect(percentile([], 50)).toBeNaN();
  });

  it('summarises error rate and throughput', () => {
    const s = summarise([10, 20, 30, 40], 1, 2);
    expect(s).toMatchObject({ requests: 4, errors: 1, error_rate: 0.25, throughput_per_s: 2 });
    expect(summarise([], 0, 1).p95_ms).toBeNull();
  });

  it('reads unlabelled metrics only', () => {
    expect(parseMetric('a 1\nb{x="y"} 2\n', 'a')).toBe(1);
    expect(parseMetric('b{x="y"} 2\n', 'b')).toBeUndefined();
  });

  it('parses options and rejects unknown ones', () => {
    expect(parseArgs(['--soak', '900']).duration).toBe(900);
    expect(parseArgs([]).clients).toBe(50);
    expect(() => parseArgs(['--nope'])).toThrow();
    expect(() => parseArgs(['--clients', 'x'])).toThrow();
  });

  it('warns above the thresholds and stays quiet below', () => {
    const report = sampleReport();
    expect(evaluate(report, parseArgs([]))).toHaveLength(2);
    const calm = { ...report, overall: { ...report.overall, error_rate: 0 }, operations: {} };
    expect(evaluate(calm, parseArgs([]))).toEqual([]);
  });

  it('renders the disclaimer and the table', () => {
    const text = renderMarkdown(sampleReport());
    expect(text).toContain('not a capacity promise');
    expect(text).toContain('| board |');
    expect(text).toContain('WARNING: example');
  });

  it('summarises sync runs and the board latency next to them', () => {
    const sync = summariseSync([100, 300, 200], 1, 2, [5, 6], [9, 12]);
    expect(sync).toMatchObject({ runs: 3, runs_failed: 1, waves: 2 });
    expect(sync.run_ms).toEqual({ p50: 200, p95: 300, max: 300 });
    expect(sync.board_during_sync.p95_ms).toBe(12);
    expect(summariseSync([], 0, 0, [], []).run_ms.p50).toBeNull();
  });

  it('parses the sync options and refuses silly sizes', () => {
    const opts = parseArgs(['--sync', '--sync-sources', '2', '--sync-items', '50']);
    expect(opts).toMatchObject({ sync: true, syncSources: 2, syncBoards: 5, syncItems: 50 });
    expect(parseArgs([]).sync).toBe(false);
    expect(() => parseArgs(['--sync', '--sync-sources', '0'])).toThrow();
    expect(() => parseArgs(['--sync', '--sync-change', '101'])).toThrow();
  });
});
