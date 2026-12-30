import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createTestApp, loginOwner } from '../testing/app.ts';

const TOKEN = 'm'.repeat(40);
let app: FastifyInstance;
let dir: string;
const auth = { authorization: `Bearer ${TOKEN}` };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'metrics-'));
  app = await createTestApp({ RUNLANE_METRICS_TOKEN: TOKEN, RUNLANE_DATA: dir });
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const scrape = async () => (await app.inject({ url: '/metrics', headers: auth })).body;

test('metrics need the token', async () => {
  expect((await app.inject('/metrics')).statusCode).toBe(401);
  const wrong = await app.inject({ url: '/metrics', headers: { authorization: 'Bearer x' } });
  expect(wrong.statusCode).toBe(401);
});

test('all new metrics are present', async () => {
  await app.inject('/health');
  const body = await scrape();
  for (const name of [
    'runlane_disk_free_bytes',
    'runlane_disk_total_bytes',
    'runlane_database_size_bytes',
    'runlane_queue_oldest_age_seconds',
    'runlane_queue_length{status="queued"}',
    'runlane_runs_finished_total{status="failed"}',
    'runlane_process_resident_memory_bytes',
    'runlane_process_heap_used_bytes',
    'runlane_process_cpu_seconds_total',
    'runlane_event_loop_delay_p99_seconds',
    'runlane_http_requests_total',
    'runlane_http_request_duration_seconds_bucket',
    'runlane_automation_overdue',
    'runlane_automation_reported_usd',
    'runlane_automation_orders{state="waiting"}',
    'runlane_queued_runs',
  ])
    expect(body).toContain(name);
});

test('histogram buckets are cumulative and end in +Inf equal to the count', async () => {
  await app.inject('/health');
  const body = await scrape();
  const lines = body
    .split('\n')
    .filter((l) =>
      l.startsWith('runlane_http_request_duration_seconds_bucket{method="GET",route="/health"'),
    );
  expect(lines.length).toBeGreaterThan(2);
  const values = lines.map((l) => Number(l.split(' ').at(-1)));
  expect(values).toEqual([...values].sort((a, b) => a - b));
  expect(lines.at(-1)).toContain('le="+Inf"');
  const count = body.match(
    /duration_seconds_count\{method="GET",route="\/health",code_class="2xx"\} (\d+)/,
  );
  expect(Number(count?.[1])).toBe(values.at(-1));
});

test('many distinct paths stay under their route pattern and unknown ones are unmatched', async () => {
  const cookies = await loginOwner(app);
  for (let i = 0; i < 30; i++) await app.inject({ url: `/api/cards/id-${i}`, cookies });
  for (let i = 0; i < 30; i++) await app.inject({ url: `/api/nothing-${i}` });
  const body = await scrape();
  expect(body).not.toMatch(/id-\d+/);
  expect(body).not.toMatch(/nothing-\d+/);
  expect(body).toContain('route="/api/cards/:id"');
  expect(body).toContain('route="unmatched"');
  const series = body.split('\n').filter((l) => l.startsWith('runlane_http_requests_total{'));
  expect(series.length).toBeLessThan(60);
});

test('no project names or ids appear in metrics', async () => {
  const cookies = await loginOwner(app);
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies,
    payload: { name: 'geheim', repo_path: dir },
  });
  await app.inject({ url: '/api/projects', cookies });
  const id = created.json()?.id as string | undefined;
  const body = await scrape();
  expect(body).not.toContain('geheim');
  if (id) expect(body).not.toContain(id);
  expect(body).not.toContain('owner@example.org');
});

test('alerts.yml has complete rules that only use exposed metrics', async () => {
  const text = readFileSync(
    new URL('../../../../deploy/enterprise/alerts.yml', import.meta.url),
    'utf8',
  );
  const blocks = text.split(/^\s+- alert: /m).slice(1);
  expect(blocks.length).toBeGreaterThanOrEqual(14);
  const body = await scrape();
  for (const block of blocks) {
    const name = block.split('\n')[0]!;
    expect(block, name).toMatch(/\n\s+expr: /);
    expect(block, name).toMatch(/severity: (warning|critical)/);
    expect(block, name).toMatch(/summary: /);
    // Label lists of `on(...)`, `by(...)` and friends name labels, not metrics.
    const expr = block
      .slice(block.indexOf('expr:'), block.indexOf('labels:'))
      .replace(/\b(on|by|ignoring|without|group_left|group_right)\s*\([^)]*\)/g, '');
    for (const metric of expr.match(/runlane_[a-z0-9_]+/g) ?? []) {
      const base = metric.replace(/_(bucket|sum|count)$/, '');
      expect(body, `${name}: ${metric}`).toContain(base);
    }
  }
  expect(text).not.toContain('\t');
});
