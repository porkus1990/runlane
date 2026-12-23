// Load and soak test (HT-3). Starts its own server on a temporary data directory and a free port,
// fills it with a synthetic data set, drives parallel clients and writes load-report.json / .md.
//
//   node scripts/load-test.mjs [--cards 10000] [--events 100000] [--runs N] [--projects 5]
//     [--members 4] [--clients 50] [--duration 60] [--soak SECONDS] [--think-ms 100]
//     [--restart] [--strict] [--out ./load-out] [--p95-ms 1000] [--error-rate 0.01] [--self-test]
//     [--sync [--sync-sources 3] [--sync-boards 5] [--sync-items 1000] [--sync-change 5]]
//
// `--sync` adds a sync scenario: the server registers invented in-memory connectors (module
// `sync-load-fake.ts`, only with RUNLANE_LOAD_FAKE_SYNC, which only this script sets), the script
// links every board to its own project and runs all links in waves while the board traffic runs.
// The report shows the duration per sync run and the board latency with and without a running wave.
//
// Run it under the shared lock so it does not distort (or get distorted by) other heavy jobs:
//   flock /tmp/flutter-build.lock pnpm load:test
// The measurement is synthetic and valid for this machine and this moment only; it is no promise
// of capacity. Thresholds are warnings (exit code 0) unless `--strict` is given; `--restart`
// consistency failures always exit with 1. No dependencies: Node built-ins only.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Ports of the running app, e2e and other tools; never used by this script. */
const FORBIDDEN_PORTS = new Set([4317, 4318, 4390, 4400]);
const READ_OPS = new Set(['board', 'cards_page', 'runs_page', 'card_open']);

// ---------------------------------------------------------------------------------------------
// Pure helpers (covered by --self-test and scripts/load-test.vitest.mjs)
// ---------------------------------------------------------------------------------------------

/** Nearest-rank percentile of an unsorted list; `NaN` for an empty list. */
export function percentile(values, p) {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

export function summarise(samples, errors, seconds) {
  const total = samples.length;
  const round = (n) => (Number.isNaN(n) ? null : Math.round(n * 10) / 10);
  return {
    requests: total,
    errors,
    error_rate: total === 0 ? 0 : errors / total,
    throughput_per_s: seconds > 0 ? Math.round((total / seconds) * 10) / 10 : 0,
    p50_ms: round(percentile(samples, 50)),
    p95_ms: round(percentile(samples, 95)),
    p99_ms: round(percentile(samples, 99)),
    max_ms: round(samples.length ? Math.max(...samples) : Number.NaN),
  };
}

/** Value of a Prometheus sample without labels, or `undefined`. */
export function parseMetric(text, name) {
  const match = new RegExp(`^${name} ([0-9.eE+-]+)$`, 'm').exec(text);
  return match ? Number(match[1]) : undefined;
}

export function parseArgs(argv) {
  const opts = {
    cards: 10_000,
    events: 100_000,
    runs: undefined,
    projects: 5,
    members: 4,
    clients: 50,
    duration: 60,
    soak: undefined,
    thinkMs: 100,
    restart: false,
    strict: false,
    out: './load-out',
    p95Ms: 1000,
    errorRate: 0.01,
    selfTest: false,
    sync: false,
    syncSources: 3,
    syncBoards: 5,
    syncItems: 1000,
    syncChange: 5,
  };
  const numeric = {
    '--sync-sources': 'syncSources',
    '--sync-boards': 'syncBoards',
    '--sync-items': 'syncItems',
    '--sync-change': 'syncChange',
    '--cards': 'cards',
    '--events': 'events',
    '--runs': 'runs',
    '--projects': 'projects',
    '--members': 'members',
    '--clients': 'clients',
    '--duration': 'duration',
    '--soak': 'soak',
    '--think-ms': 'thinkMs',
    '--p95-ms': 'p95Ms',
    '--error-rate': 'errorRate',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--restart') opts.restart = true;
    else if (arg === '--strict') opts.strict = true;
    else if (arg === '--self-test') opts.selfTest = true;
    else if (arg === '--sync') opts.sync = true;
    else if (arg === '--out') opts.out = argv[++i] ?? '';
    else if (arg in numeric) {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value < 0) throw new Error(`${arg} needs a number`);
      opts[numeric[arg]] = value;
    } else throw new Error(`Unknown option ${arg}`);
  }
  if (!opts.out) throw new Error('--out needs a directory');
  if (opts.clients < 1 || opts.projects < 1)
    throw new Error('--clients and --projects must be >= 1');
  if (opts.soak !== undefined) opts.duration = opts.soak;
  if (opts.sync) {
    if (
      opts.syncSources < 1 ||
      opts.syncSources > 26 ||
      opts.syncBoards < 1 ||
      opts.syncBoards > 999
    )
      throw new Error('--sync-sources needs 1..26 and --sync-boards 1..999');
    if (opts.syncItems < 1 || opts.syncItems > 99_999 || opts.syncChange > 100)
      throw new Error('--sync-items needs 1..99999 and --sync-change 0..100');
  }
  return opts;
}

/** Threshold warnings: p95 of reads, error rate and open event streams. */
export function evaluate(report, opts) {
  const warnings = [];
  for (const [name, s] of Object.entries(report.operations)) {
    if (READ_OPS.has(name) && s.p95_ms !== null && s.p95_ms > opts.p95Ms)
      warnings.push(`${name}: p95 ${s.p95_ms} ms exceeds ${opts.p95Ms} ms`);
  }
  const total = report.overall;
  if (total.error_rate > opts.errorRate)
    warnings.push(
      `error rate ${(total.error_rate * 100).toFixed(2)} % exceeds ${(opts.errorRate * 100).toFixed(2)} %`,
    );
  if (report.sse.failed > 0)
    warnings.push(`${report.sse.failed} event stream(s) failed to connect`);
  if (report.sync) {
    if (report.sync.runs_failed > 0) warnings.push(`${report.sync.runs_failed} sync run(s) failed`);
    if (report.sync.runs === 0) warnings.push('no sync run finished during the load');
    const during = report.sync.board_during_sync;
    if (during.p95_ms !== null && during.p95_ms > opts.p95Ms)
      warnings.push(
        `board reads while a sync wave runs: p95 ${during.p95_ms} ms exceeds ${opts.p95Ms} ms`,
      );
  }
  return warnings;
}

const fmt = (n) => (n === null || n === undefined ? '-' : String(n));
const mb = (bytes) => Math.round(bytes / 1048576);

export function renderMarkdown(report) {
  const d = report.dataset;
  const lines = [
    '# Load test report',
    '',
    '> Synthetic measurement of this machine at this moment. It is not a capacity promise and says nothing about other hardware, data or usage.',
    '',
    `- Started: ${report.started_at}`,
    `- Mode: ${report.mode}, ${report.clients} parallel clients, ${report.duration_s} s, think time ${report.think_ms} ms`,
    `- Data set: ${d.projects} projects, ${d.cards} cards, ${d.runs} runs, ${d.events} run events, ${d.members} members`,
    `- Requests: ${report.overall.requests}, errors: ${report.overall.errors} (${(report.overall.error_rate * 100).toFixed(2)} %), throughput ${report.overall.throughput_per_s} requests/s`,
    `- Event streams: ${report.sse.connected} open, ${report.sse.failed} failed, ${report.sse.messages} messages received`,
    `- Machine: ${report.machine.platform}, ${report.machine.cpus} CPUs, Node ${report.machine.node}`,
    '',
    '## Latency per request type',
    '',
    '| Type | Requests | Errors | Req/s | p50 ms | p95 ms | p99 ms | max ms |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const [name, s] of Object.entries(report.operations))
    lines.push(
      `| ${name} | ${s.requests} | ${s.errors} | ${s.throughput_per_s} | ${fmt(s.p50_ms)} | ${fmt(s.p95_ms)} | ${fmt(s.p99_ms)} | ${fmt(s.max_ms)} |`,
    );
  lines.push('', '## Server memory (resident set size)', '');
  if (report.memory.length === 0) lines.push('No samples.');
  else {
    const first = report.memory[0];
    const last = report.memory.at(-1);
    const peak = Math.max(...report.memory.map((m) => m.rss_bytes));
    lines.push(
      `Start ${mb(first.rss_bytes)} MB, end ${mb(last.rss_bytes)} MB, peak ${mb(peak)} MB (${report.memory.length} samples, source ${report.memory_source}).`,
      '',
      '| t (s) | RSS MB | Heap MB | Event loop p99 ms |',
      '|---|---|---|---|',
    );
    const step = Math.max(1, Math.ceil(report.memory.length / 30));
    report.memory.forEach((m, i) => {
      if (i % step === 0 || i === report.memory.length - 1)
        lines.push(
          `| ${m.t_s} | ${mb(m.rss_bytes)} | ${m.heap_bytes ? mb(m.heap_bytes) : '-'} | ${m.event_loop_p99_ms ?? '-'} |`,
        );
    });
  }
  if (report.restart) {
    const r = report.restart;
    lines.push(
      '',
      '## Restart scenario (SIGKILL under load)',
      '',
      `- Ready again after: ${r.ready_after_ms} ms`,
      `- Requests interrupted by the kill (not counted as errors): ${r.interrupted}`,
      `- Confirmed comments before the kill: ${r.comments_confirmed}, missing afterwards: ${r.comments_missing}`,
      `- Runs still \`running\` without a runner after the sweep: ${r.stale_running}`,
      `- Checks: ${r.checks.map((c) => `${c.ok ? 'OK' : 'FAILED'} ${c.name}`).join('; ')}`,
    );
  }
  if (report.sync) {
    const y = report.sync;
    lines.push(
      '',
      '## Sync scenario',
      '',
      `- Set-up: ${y.sources} sources x ${y.boards} boards x ${y.items} items = ${y.sources * y.boards * y.items} external items, ${y.sources * y.boards} links (one project each), ${y.change_percent} % of the items changed before every wave after the first`,
      `- Waves: ${y.waves}, finished runs: ${y.runs}, failed: ${y.runs_failed}, first import of all links: ${fmt(y.first_import_s)} s`,
      `- Duration per run (ms): p50 ${fmt(y.run_ms.p50)}, p95 ${fmt(y.run_ms.p95)}, max ${fmt(y.run_ms.max)}`,
      ...(y.runs_failed > 0
        ? [`- Failure reasons: ${JSON.stringify(y.failure_reasons ?? {})}`]
        : []),
      '',
      '| Board load while | Requests | p50 ms | p95 ms | p99 ms | max ms |',
      '|---|---|---|---|---|---|',
    );
    for (const [label, s] of [
      ['no sync wave running', y.board_idle],
      ['a sync wave running', y.board_during_sync],
    ])
      lines.push(
        `| ${label} | ${s.requests} | ${fmt(s.p50_ms)} | ${fmt(s.p95_ms)} | ${fmt(s.p99_ms)} | ${fmt(s.max_ms)} |`,
      );
    lines.push('', '(Board load = board and card_open reads.)');
  }
  lines.push('', '## Warnings', '');
  if (report.warnings.length === 0)
    lines.push('None (thresholds are generous defaults, not targets).');
  else for (const w of report.warnings) lines.push(`- WARNING: ${w}`);
  return lines.join('\n') + '\n';
}

/** Duration summary of sync runs (milliseconds) and the board latency with and without a running wave. */
export function summariseSync(durations, failed, waves, idle, during) {
  const round = (n) => (Number.isNaN(n) ? null : Math.round(n));
  return {
    runs: durations.length,
    runs_failed: failed,
    waves,
    run_ms: {
      p50: round(percentile(durations, 50)),
      p95: round(percentile(durations, 95)),
      max: round(durations.length ? Math.max(...durations) : Number.NaN),
    },
    board_idle: summarise(idle, 0, 1),
    board_during_sync: summarise(during, 0, 1),
  };
}

function selfTest() {
  const assert = (cond, message) => {
    if (!cond) {
      process.stderr.write(`load-test self-test failed: ${message}\n`);
      process.exit(1);
    }
  };
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1);
  assert(percentile(hundred, 50) === 50, 'p50');
  assert(percentile(hundred, 95) === 95, 'p95');
  assert(percentile(hundred, 99) === 99, 'p99');
  assert(percentile([5], 99) === 5, 'single value');
  assert(Number.isNaN(percentile([], 50)), 'empty');
  assert(percentile([3, 1, 2], 100) === 3, 'unsorted input');
  assert(parseMetric('# TYPE x gauge\nx 12.5\ny 1\n', 'x') === 12.5, 'metric');
  assert(parseMetric('x{a="b"} 3\n', 'x') === undefined, 'labelled metric ignored');
  assert(parseArgs(['--clients', '10', '--soak', '900']).duration === 900, 'soak sets duration');
  const report = sampleReport();
  const markdown = renderMarkdown(report);
  assert(markdown.includes('not a capacity promise'), 'disclaimer');
  assert(markdown.includes('| board |'), 'table row');
  assert(markdown.includes('WARNING'), 'warning rendered');
  assert(evaluate(report, parseArgs([])).length === 2, 'two warnings expected');
  const sync = summariseSync([100, 300, 200], 0, 1, [5, 6], [9, 12]);
  assert(sync.run_ms.p50 === 200 && sync.run_ms.max === 300, 'sync run durations');
  assert(sync.board_during_sync.p95_ms === 12, 'board latency during sync');
  assert(parseArgs(['--sync', '--sync-items', '10']).syncItems === 10, 'sync option');
  process.stdout.write('load-test self-test passed.\n');
}

export function sampleReport() {
  return {
    started_at: '2026-01-01T00:00:00.000Z',
    mode: 'run',
    clients: 2,
    duration_s: 1,
    think_ms: 0,
    dataset: { projects: 1, cards: 2, runs: 1, events: 3, members: 0 },
    machine: { platform: 'linux', cpus: 1, node: 'v22' },
    overall: { requests: 10, errors: 2, error_rate: 0.2, throughput_per_s: 10 },
    operations: { board: summarise([1, 2, 3, 2000], 2, 1) },
    sse: { connected: 2, failed: 0, messages: 0 },
    memory: [{ t_s: 0, rss_bytes: 104857600, heap_bytes: 52428800, event_loop_p99_ms: 1.5 }],
    memory_source: 'metrics',
    restart: null,
    warnings: ['example'],
  };
}

// ---------------------------------------------------------------------------------------------
// Process and server handling
// ---------------------------------------------------------------------------------------------

const children = new Set();
let tempDir;

/** Ends every process this script started; safe to call more than once and from `exit`. */
function cleanup() {
  for (const child of children) {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
  children.clear();
  if (tempDir) {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    tempDir = undefined;
  }
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const attempt = (left) => {
      const probe = createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address();
        probe.close(() => {
          if (FORBIDDEN_PORTS.has(port) && left > 0) attempt(left - 1);
          else resolvePort(port);
        });
      });
    };
    attempt(10);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (n) => Math.floor(Math.random() * n);
const secret = () => randomBytes(24).toString('base64url');

function startServer(env, logFile) {
  const log = [];
  const child = spawn(process.execPath, ['apps/server/src/main.ts', 'serve'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  const keep = (chunk) => {
    log.push(String(chunk));
    if (log.length > 200) log.shift();
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  child.on('exit', () => children.delete(child));
  child.tail = () => log.join('').split('\n').slice(-20).join('\n');
  child.logFile = logFile;
  return child;
}

async function waitReady(base, token, child, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Server exited early:\n${child.tail()}`);
    try {
      const response = await fetch(`${base}/ready`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (response.status === 200) return;
    } catch {
      /* not listening yet */
    }
    await sleep(200);
  }
  throw new Error(`Server not ready in time:\n${child.tail()}`);
}

// ---------------------------------------------------------------------------------------------
// Client behaviour
// ---------------------------------------------------------------------------------------------

function makeApi(base) {
  return async function api(session, method, path, body) {
    const headers = { cookie: session.cookie };
    if (method !== 'GET') {
      headers['content-type'] = 'application/json';
      headers.origin = base;
    }
    const response = await fetch(base + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    return { status: response.status, json, response };
  };
}

async function login(base, email, password) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (response.status !== 200) throw new Error(`Login failed (${response.status})`);
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .filter((c) => !c.endsWith('='))
    .join('; ');
  if (!cookie) throw new Error('Login returned no session cookie');
  return { cookie };
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

async function main(opts) {
  const startedAt = new Date().toISOString();
  const out = resolve(opts.out);
  mkdirSync(out, { recursive: true });
  tempDir = mkdtempSync(join(tmpdir(), 'runlane-load-'));
  const dataDir = join(tempDir, 'data');
  mkdirSync(dataDir);

  // 1. Synthetic data set, written directly into the database before the first start.
  const seedArgs = [
    'packages/db/src/load-seed.ts',
    join(dataDir, 'runlane.db'),
    '--projects',
    String(opts.projects),
    '--cards',
    String(opts.cards),
    '--events',
    String(opts.events),
  ];
  if (opts.runs !== undefined) seedArgs.push('--runs', String(opts.runs));
  process.stdout.write('Seeding data set ...\n');
  const seeded = spawnSync(process.execPath, seedArgs, { cwd: ROOT, encoding: 'utf8' });
  if (seeded.status !== 0) throw new Error(`Seeding failed:\n${seeded.stderr}`);
  const dataset = JSON.parse(seeded.stdout.trim());

  // 2. Own server: temporary data, free port, nothing inherited from the caller's environment.
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const ownerEmail = 'owner@load.example';
  const ownerPassword = secret() + 'aA1-';
  const metricsToken = secret() + secret();
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: tempDir,
    TZ: 'UTC',
    RUNLANE_DATA: dataDir,
    RUNLANE_PORT: String(port),
    RUNLANE_HOST: '127.0.0.1',
    RUNLANE_PUBLIC_URL: base,
    RUNLANE_OWNER_EMAIL: ownerEmail,
    RUNLANE_OWNER_PASSWORD: ownerPassword,
    RUNLANE_METRICS_TOKEN: metricsToken,
    RUNLANE_MASTER_KEY: randomBytes(32).toString('base64'),
    RUNLANE_EMBEDDED_RUNNER: '0',
    RUNLANE_BACKUP: '0',
    RUNLANE_LOG_LEVEL: 'warn',
    RUNLANE_WEB_DIST: join(tempDir, 'no-web'),
  };
  // Invented in-memory sync connectors (module sync-load-fake.ts); only this script sets the variable.
  if (opts.sync)
    env.RUNLANE_LOAD_FAKE_SYNC = `${opts.syncSources}:${opts.syncBoards}:${opts.syncItems}`;
  process.stdout.write(`Starting server on port ${port} ...\n`);
  let server = startServer(env);
  await waitReady(base, metricsToken, server);

  const api = makeApi(base);
  const owner = await login(base, ownerEmail, ownerPassword);
  const projectList = (await api(owner, 'GET', '/api/projects')).json?.projects ?? [];
  if (projectList.length === 0) throw new Error('No projects found after seeding');

  // 3. Members with the developer role in every project.
  const sessions = [owner];
  for (let m = 0; m < opts.members; m++) {
    const email = `member${m}@load.example`;
    const password = secret() + 'aA1-';
    const created = await api(owner, 'POST', '/api/team', {
      name: `Mitglied ${m}`,
      email,
      password,
    });
    if (created.status !== 201) throw new Error(`Creating a member failed (${created.status})`);
    for (const project of projectList)
      await api(owner, 'PUT', `/api/team/${created.json.id}/projects/${project.id}`, {
        role: 'developer',
      });
    const temporary = await login(base, email, password);
    const next = secret() + 'bB2-';
    const changed = await api(temporary, 'POST', '/api/auth/password', {
      current_password: password,
      new_password: next,
    });
    if (changed.status !== 200) throw new Error(`Password change failed (${changed.status})`);
    sessions.push(await login(base, email, next));
  }

  // 4. Card pool per project from the real board answers (also yields the column ids).
  const pool = [];
  for (const project of projectList) {
    const board = (await api(owner, 'GET', `/api/projects/${project.id}/board`)).json;
    const roles = new Map((board.columns ?? []).map((c) => [c.id, c.role]));
    const targets = (board.columns ?? [])
      .filter((c) => ['backlog', 'todo', 'review', 'waiting'].includes(c.role))
      .map((c) => c.id);
    const cards = (board.cards ?? [])
      .filter((c) => roles.get(c.column_id) !== 'running' && roles.get(c.column_id) !== 'done')
      .slice(0, 2000)
      .map((c) => c.id);
    if (cards.length > 0 && targets.length > 1) pool.push({ project: project.id, cards, targets });
  }
  if (pool.length === 0) throw new Error('No movable cards found');

  // 4b. Sync scenario: sources, discovered boards, one new project per board.
  const syncLinks = []; // { project, link }
  const syncRuns = { durations: [], failed: 0, waves: 0, firstImportS: null, reasons: {} };
  const why = (key) => (syncRuns.reasons[key] = (syncRuns.reasons[key] ?? 0) + 1);
  if (opts.sync) {
    process.stdout.write(
      `Sync set-up: ${opts.syncSources} sources x ${opts.syncBoards} boards x ${opts.syncItems} items ...\n`,
    );
    const must = (result, status, what) => {
      if (result.status !== status)
        throw new Error(
          `Sync set-up: ${what} failed (${result.status} ${JSON.stringify(result.json)})`,
        );
      return result.json;
    };
    const connection = must(
      await api(owner, 'POST', '/api/connections', {
        type: 'github',
        name: 'Lasttest-Zugang',
        config: {},
        secret: `load-${secret()}`,
      }),
      201,
      'connection',
    );
    for (let s = 0; s < opts.syncSources; s++) {
      const connector = `load-${String.fromCharCode(97 + (s % 26))}${s >= 26 ? s : ''}`;
      const source = must(
        await api(owner, 'POST', '/api/sync/sources', {
          connector,
          name: `Lastquelle ${s}`,
          config: { pageSize: 200 },
          connection_id: connection.id ?? connection.connection?.id,
        }),
        201,
        'source',
      );
      const sourceId = source.id ?? source.source?.id;
      must(await api(owner, 'POST', `/api/sync/sources/${sourceId}/discover`, {}), 202, 'discover');
      let boards = [];
      let listed;
      const until = Date.now() + 60_000;
      while (Date.now() < until) {
        listed = await api(owner, 'GET', `/api/sync/sources/${sourceId}/boards?limit=200`);
        boards = listed.json?.boards ?? [];
        if (boards.length >= opts.syncBoards) break;
        await sleep(300);
      }
      if (boards.length < opts.syncBoards)
        throw new Error(
          `Sync set-up: boards were not discovered (${listed?.status} ${JSON.stringify(listed?.json).slice(0, 300)} source ${JSON.stringify((await api(owner, 'GET', `/api/sync/sources/${sourceId}`)).json).slice(0, 600)})`,
        );
      const linked = must(
        await api(owner, 'POST', `/api/sync/sources/${sourceId}/boards/link`, {
          boards: boards.slice(0, opts.syncBoards).map((b, i) => ({
            board_id: b.id,
            create: { name: `Sync ${s}-${i}`, slug: `sync-${s}-${i}` },
            profile: 'standard',
          })),
        }),
        201,
        'link boards',
      );
      for (const entry of linked.links ?? [])
        syncLinks.push({ project: entry.project.id, link: entry.link.id });
    }
  }

  async function syncWave() {
    const t0 = performance.now();
    state.syncActive = true;
    const started = [];
    for (const l of syncLinks) {
      const r = await api(owner, 'POST', `/api/projects/${l.project}/sync-links/${l.link}/run`, {});
      if (r.status === 202) started.push(l);
      else {
        syncRuns.failed += 1;
        why(`start ${r.status} ${r.json?.error?.code ?? ''}`);
      }
    }
    const pending = new Set(started.map((l) => l.link));
    const seen = new Set();
    const until = Date.now() + 15 * 60_000;
    while (pending.size > 0 && Date.now() < until && !state.stop) {
      await sleep(500);
      for (const l of started) {
        if (!pending.has(l.link)) continue;
        const runs = (
          await api(owner, 'GET', `/api/projects/${l.project}/sync-links/${l.link}/runs?limit=1`)
        ).json?.runs;
        const run = runs?.[0];
        if (!run || run.status === 'running' || run.status === 'queued' || seen.has(run.id))
          continue;
        seen.add(run.id);
        pending.delete(l.link);
        if (run.status === 'succeeded' || run.status === 'partial')
          syncRuns.durations.push(Date.parse(run.finished_at) - Date.parse(run.started_at));
        else {
          syncRuns.failed += 1;
          why(`run ${run.status} ${run.error_code ?? ''}`);
        }
      }
    }
    state.syncActive = false;
    syncRuns.waves += 1;
    if (syncRuns.firstImportS === null)
      syncRuns.firstImportS = Math.round((performance.now() - t0) / 100) / 10;
  }
  async function syncLoop() {
    if (!opts.sync) return;
    // Let the board traffic run alone first so the comparison has a baseline.
    await sleep(Math.min(10_000, opts.duration * 100));
    while (!state.stop) {
      if (syncRuns.waves > 0 && opts.syncChange > 0)
        await api(owner, 'POST', '/api/test/sync-load/touch', { percent: opts.syncChange });
      const waveStart = Date.now();
      if (!state.down) await syncWave();
      // The run route allows 30 calls per minute: pace the waves (2 s per link between two wave starts).
      const pause = syncLinks.length * 2000 - (Date.now() - waveStart);
      for (let waited = 0; waited < pause && !state.stop; waited += 250) await sleep(250);
    }
  }

  // 5. Load.
  const stats = new Map(); // name -> { samples, errors }
  const state = {
    stop: false,
    down: false,
    interrupted: 0,
    sseConnected: 0,
    sseFailed: 0,
    sseMessages: 0,
    syncActive: false,
  };
  const boardIdle = [];
  const boardDuring = [];
  const confirmed = []; // comments acknowledged with 201
  const record = (name, ms, failed) => {
    let s = stats.get(name);
    if (!s) stats.set(name, (s = { samples: [], errors: 0 }));
    s.samples.push(ms);
    if (failed) s.errors += 1;
  };
  async function timed(name, call) {
    const t0 = performance.now();
    let result;
    try {
      result = await call();
    } catch {
      // Connection refused or reset while the server is being killed on purpose.
      if (state.down) {
        state.interrupted += 1;
        return undefined;
      }
      record(name, performance.now() - t0, true);
      return undefined;
    }
    const ms = performance.now() - t0;
    if (state.down && result.status >= 500) {
      state.interrupted += 1;
      return result;
    }
    record(name, ms, result.status >= 400);
    if (name === 'board' || name === 'card_open')
      (state.syncActive ? boardDuring : boardIdle).push(ms);
    return result;
  }

  const controllers = [];
  async function holdStream(session) {
    const controller = new AbortController();
    controllers.push(controller);
    let counted = false;
    while (!state.stop) {
      try {
        const response = await fetch(`${base}/api/events`, {
          headers: { cookie: session.cookie, accept: 'text/event-stream' },
          signal: controller.signal,
        });
        if (response.status !== 200 || !response.body) throw new Error(`status ${response.status}`);
        if (!counted) {
          counted = true;
          state.sseConnected += 1;
        }
        const decoder = new TextDecoder();
        for await (const chunk of response.body)
          state.sseMessages += decoder.decode(chunk).split('\ndata: ').length - 1;
      } catch {
        if (state.stop) return;
        if (!counted && !state.down) {
          counted = true;
          state.sseFailed += 1;
        }
      }
      await sleep(500); // reconnect, as the browser does
    }
  }

  async function client(index) {
    const session = sessions[index % sessions.length];
    let cardsCursor = '';
    let runsCursor = '';
    while (!state.stop) {
      if (state.down) {
        await sleep(100);
        continue;
      }
      const target = pool[rand(pool.length)];
      const cardId = target.cards[rand(target.cards.length)];
      const roll = rand(100);
      if (roll < 15)
        await timed('board', () => api(session, 'GET', `/api/projects/${target.project}/board`));
      else if (roll < 35) {
        const result = await timed('cards_page', () =>
          api(
            session,
            'GET',
            `/api/cards?limit=50${cardsCursor ? `&cursor=${encodeURIComponent(cardsCursor)}` : ''}`,
          ),
        );
        cardsCursor = result?.json?.next_cursor ?? '';
      } else if (roll < 50) {
        const result = await timed('runs_page', () =>
          api(
            session,
            'GET',
            `/api/runs?limit=50${runsCursor ? `&cursor=${encodeURIComponent(runsCursor)}` : ''}`,
          ),
        );
        runsCursor = result?.json?.next_cursor ?? '';
      } else if (roll < 75)
        await timed('card_open', () => api(session, 'GET', `/api/cards/${cardId}`));
      else if (roll < 88) {
        const result = await timed('comment', () =>
          api(session, 'POST', `/api/cards/${cardId}/comments`, { body: `Lasttest ${Date.now()}` }),
        );
        if (result?.status === 201) confirmed.push({ card: cardId, id: result.json.comment.id });
      } else {
        const column = target.targets[rand(target.targets.length)];
        await timed('move', () =>
          api(session, 'POST', `/api/cards/${cardId}/move`, { column_id: column }),
        );
      }
      if (opts.thinkMs > 0) await sleep(rand(opts.thinkMs * 2));
    }
  }

  // Memory: from /metrics (needs the token), falls back to /proc on Linux.
  const memory = [];
  let memorySource = 'metrics';
  const t0 = Date.now();
  async function sampleMemory() {
    const t = Math.round((Date.now() - t0) / 1000);
    try {
      const response = await fetch(`${base}/metrics`, {
        headers: { authorization: `Bearer ${metricsToken}` },
      });
      const text = await response.text();
      const rss = parseMetric(text, 'runlane_process_resident_memory_bytes');
      if (rss !== undefined) {
        const loop = parseMetric(text, 'runlane_event_loop_delay_p99_seconds');
        memory.push({
          t_s: t,
          rss_bytes: rss,
          heap_bytes: parseMetric(text, 'runlane_process_heap_used_bytes') ?? 0,
          event_loop_p99_ms: loop === undefined ? null : Math.round(loop * 10000) / 10,
        });
        return;
      }
    } catch {
      /* server down or busy: try /proc */
    }
    if (server.pid && existsSync(`/proc/${server.pid}/status`)) {
      const match = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${server.pid}/status`, 'utf8'));
      if (match) {
        memorySource = 'proc';
        memory.push({
          t_s: t,
          rss_bytes: Number(match[1]) * 1024,
          heap_bytes: 0,
          event_loop_p99_ms: null,
        });
      }
    }
  }

  process.stdout.write(
    `Load: ${opts.clients} clients for ${opts.duration} s${opts.restart ? ' with a kill in the middle' : ''} ...\n`,
  );
  const sampleEvery = opts.duration > 300 ? 10_000 : 5_000;
  const sampler = setInterval(() => void sampleMemory(), sampleEvery);
  await sampleMemory();
  const startMs = Date.now();
  const clients = Array.from({ length: opts.clients }, (_, i) => {
    void holdStream(sessions[i % sessions.length]);
    return client(i);
  });

  const syncDone = syncLoop();
  let restart = null;
  if (opts.restart) {
    await sleep((opts.duration * 1000) / 2);
    restart = await killAndRestart();
  }
  const remaining = opts.duration * 1000 - (Date.now() - startMs);
  if (remaining > 0) await sleep(remaining);
  state.stop = true;
  clearInterval(sampler);
  for (const c of controllers) c.abort();
  await Promise.allSettled([...clients, syncDone]);
  await sampleMemory();
  const seconds = (Date.now() - startMs) / 1000;

  async function killAndRestart() {
    const before = confirmed.length;
    const confirmedBefore = confirmed.slice();
    state.down = true;
    const killedAt = Date.now();
    server.kill('SIGKILL');
    await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
    await sleep(300);
    server = startServer(env);
    await waitReady(base, metricsToken, server);
    const readyAfterMs = Date.now() - killedAt;
    const checks = [];
    const ready = await fetch(`${base}/ready`, {
      headers: { authorization: `Bearer ${metricsToken}` },
    });
    checks.push({ name: '/ready answers ok', ok: ready.status === 200 });
    let missing = 0;
    for (const c of confirmedBefore) {
      const list = await api(owner, 'GET', `/api/cards/${c.card}/comments`);
      if (!list.json?.comments?.some((x) => x.id === c.id)) missing += 1;
    }
    checks.push({ name: 'confirmed comments survived', ok: missing === 0 });
    // The periodic sweep (10 s tick) must end runs that claim to run without a runner.
    let stale = Number.POSITIVE_INFINITY;
    const until = Date.now() + 45_000;
    while (Date.now() < until) {
      const running = await api(owner, 'GET', '/api/runs?status=running&limit=50');
      stale = (running.json?.runs ?? []).filter((r) => !r.runner_id).length;
      if (stale === 0) break;
      await sleep(1000);
    }
    checks.push({ name: 'no orphaned running runs after the sweep', ok: stale === 0 });
    state.down = false;
    return {
      ready_after_ms: readyAfterMs,
      interrupted: state.interrupted,
      comments_confirmed: before,
      comments_missing: missing,
      stale_running: Number.isFinite(stale) ? stale : -1,
      checks,
    };
  }

  // 6. Report.
  const operations = {};
  let allSamples = [];
  let allErrors = 0;
  for (const [name, s] of [...stats.entries()].sort()) {
    operations[name] = summarise(s.samples, s.errors, seconds);
    allSamples = allSamples.concat(s.samples);
    allErrors += s.errors;
  }
  const report = {
    started_at: startedAt,
    mode: opts.soak !== undefined ? 'soak' : opts.restart ? 'run+restart' : 'run',
    clients: opts.clients,
    duration_s: Math.round(seconds),
    think_ms: opts.thinkMs,
    dataset: { ...dataset, members: opts.members },
    machine: {
      platform: process.platform,
      cpus: (await import('node:os')).cpus().length,
      node: process.version,
    },
    overall: summarise(allSamples, allErrors, seconds),
    operations,
    sse: { connected: state.sseConnected, failed: state.sseFailed, messages: state.sseMessages },
    memory,
    memory_source: memorySource,
    restart,
    sync: opts.sync
      ? {
          ...summariseSync(
            syncRuns.durations,
            syncRuns.failed,
            syncRuns.waves,
            boardIdle,
            boardDuring,
          ),
          sources: opts.syncSources,
          boards: opts.syncBoards,
          items: opts.syncItems,
          change_percent: opts.syncChange,
          first_import_s: syncRuns.firstImportS,
          failure_reasons: syncRuns.reasons,
        }
      : null,
    warnings: [],
  };
  delete report.overall.p50_ms;
  delete report.overall.p95_ms;
  delete report.overall.p99_ms;
  delete report.overall.max_ms;
  report.warnings = evaluate(report, opts);
  if (restart)
    for (const c of restart.checks)
      if (!c.ok) report.warnings.push(`restart check failed: ${c.name}`);
  writeFileSync(join(out, 'load-report.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(out, 'load-report.md'), renderMarkdown(report));
  process.stdout.write(renderMarkdown(report));
  process.stdout.write(`Report: ${join(out, 'load-report.md')}\n`);

  const restartFailed = restart?.checks.some((c) => !c.ok) ?? false;
  return restartFailed || (opts.strict && report.warnings.length > 0) ? 1 : 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  let code = 1;
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.selfTest) {
      selfTest();
      process.exit(0);
    }
    process.on('exit', cleanup);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.on(signal, () => {
        cleanup();
        process.exit(130);
      });
    code = await main(opts);
  } catch (error) {
    process.stderr.write(`Load test failed: ${error instanceof Error ? error.message : error}\n`);
  }
  cleanup();
  process.exit(code);
}
