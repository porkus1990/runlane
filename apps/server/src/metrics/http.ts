/**
 * In-process HTTP metrics in the Prometheus text format (no dependency).
 * Labels are fixed enumerations only: method, route pattern, status class. Never concrete paths,
 * ids, names or texts. The number of series is capped (`MAX_SERIES`).
 */
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';

/** Upper bounds in seconds; `+Inf` is added on output. */
export const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
/** Hard cap of distinct method/route/code_class combinations; further ones count as `other`. */
const MAX_SERIES = 600;

interface Series {
  count: number;
  sum: number;
  buckets: number[];
}

export interface HttpMetrics {
  observe(method: string, route: string | undefined, status: number, seconds: number): void;
  render(): string;
  /** Event loop delay since the last call, in seconds. */
  eventLoop(): { p99: number; max: number };
  close(): void;
}

function codeClass(status: number): string {
  const c = Math.floor(status / 100);
  return c >= 1 && c <= 5 ? `${c}xx` : 'other';
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export function createHttpMetrics(): HttpMetrics {
  const series = new Map<string, Series>();
  const loop: IntervalHistogram = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();

  function slot(key: string): Series {
    let s = series.get(key);
    if (!s) {
      s = { count: 0, sum: 0, buckets: LATENCY_BUCKETS.map(() => 0) };
      series.set(key, s);
    }
    return s;
  }

  return {
    observe(method, route, status, seconds) {
      const m = METHODS.has(method) ? method : 'OTHER';
      let key = `${m}\u0000${route && route.startsWith('/') ? route : 'unmatched'}\u0000${codeClass(status)}`;
      if (!series.has(key) && series.size >= MAX_SERIES)
        key = `${m}\u0000other\u0000${codeClass(status)}`;
      const s = slot(key);
      s.count += 1;
      s.sum += seconds;
      LATENCY_BUCKETS.forEach((le, i) => {
        if (seconds <= le) s.buckets[i]! += 1;
      });
    },
    render() {
      const lines = [
        '# TYPE runlane_http_requests_total counter',
        '# TYPE runlane_http_request_duration_seconds histogram',
      ];
      const requests: string[] = [];
      const durations: string[] = [];
      for (const [key, s] of [...series].sort(([a], [b]) => a.localeCompare(b))) {
        const [method, route, cls] = key.split('\u0000');
        const base = `method="${method}",route="${escapeLabel(route!)}",code_class="${cls}"`;
        requests.push(`runlane_http_requests_total{${base}} ${s.count}`);
        LATENCY_BUCKETS.forEach((le, i) =>
          durations.push(
            `runlane_http_request_duration_seconds_bucket{${base},le="${le}"} ${s.buckets[i]}`,
          ),
        );
        durations.push(
          `runlane_http_request_duration_seconds_bucket{${base},le="+Inf"} ${s.count}`,
        );
        durations.push(`runlane_http_request_duration_seconds_sum{${base}} ${s.sum}`);
        durations.push(`runlane_http_request_duration_seconds_count{${base}} ${s.count}`);
      }
      return [lines[0], ...requests, lines[1], ...durations].join('\n') + '\n';
    },
    eventLoop() {
      const p99 = loop.count > 0 ? loop.percentile(99) / 1e9 : 0;
      const max = loop.count > 0 ? loop.max / 1e9 : 0;
      loop.reset();
      return { p99, max };
    },
    close() {
      loop.disable();
    },
  };
}
