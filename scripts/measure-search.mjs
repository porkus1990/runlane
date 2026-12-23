// Small latency measurement for lists, search and approvals on a synthetic data set.
//   node scripts/measure-search.mjs [--cards 10000] [--events 100000] [--rounds 20]
// In-process server on a temporary database file; invented data, no external services.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : Number(process.argv[i + 1]);
};
const CARDS = arg('cards', 10_000);
const EVENTS = arg('events', 100_000);
const ROUNDS = arg('rounds', 20);
const root = new URL('../', import.meta.url);
const { openDatabase } = await import(new URL('packages/db/src/index.ts', root));
const { buildApp } = await import(new URL('apps/server/src/app.ts', root));
const { loadConfig } = await import(new URL('apps/server/src/config.ts', root));

const dir = mkdtempSync(join(tmpdir(), 'rl-measure-'));
const owner = { email: 'owner@example.org', password: 'test-password-123' };
const config = loadConfig({
  RUNLANE_LOG_LEVEL: 'silent',
  RUNLANE_OWNER_EMAIL: owner.email,
  RUNLANE_OWNER_PASSWORD: owner.password,
  RUNLANE_WEB_DIST: 'does-not-exist',
  RUNLANE_DATA: dir,
  RUNLANE_MASTER_KEY: randomBytes(32).toString('base64'),
});
const db = openDatabase(join(dir, 'measure.db'));
const app = await buildApp({ config, db });
try {
  await app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: config.publicUrl },
    body: JSON.stringify(owner),
  });
  const cookie = login.headers.getSetCookie()[0].split(';')[0];

  const { repos } = app.ctx;
  const project = repos.projects.create({ slug: 'load', name: 'Load', sort: 'a0' });
  const column = repos.columns.create({
    project_id: project.id,
    name: 'Todo',
    role: 'todo',
    sort: 'a0',
  });
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];
  const text = (i) => `${words[i % 8]} ${words[(i * 3 + 1) % 8]} item ${i}`;
  const now = new Date().toISOString();
  const raw = db.$client;
  const card = raw.prepare(
    'INSERT INTO cards (id, created_at, updated_at, project_id, column_id, number, title, body, acceptance, sort) VALUES (?,?,?,?,?,?,?,?,?,?)',
  );
  const run = raw.prepare(
    "INSERT INTO runs (id, created_at, updated_at, card_id, attempt, status, executor, prompt, result) VALUES (?,?,?,?,1,?,'claude-code','',?)",
  );
  const event = raw.prepare(
    'INSERT INTO run_events (id, created_at, updated_at, run_id, seq, type, payload) VALUES (?,?,?,?,?,?,?)',
  );
  const approval = raw.prepare(
    "INSERT INTO approvals (id, created_at, updated_at, run_id, card_id, kind, request, status) VALUES (?,?,?,?,?,'tool_call','{}',?)",
  );
  const id = (p, i) => p + String(i).padStart(24, '0');
  const RUNS = Math.max(1, Math.floor(CARDS / 5));
  raw.transaction(() => {
    for (let i = 0; i < CARDS; i += 1)
      card.run(
        id('C', i),
        now,
        now,
        project.id,
        column.id,
        i + 1,
        `Card ${text(i)}`,
        `Body ${text(i + 1)} ${'lorem ipsum '.repeat(20)}`,
        `Done when ${text(i + 2)}`,
        id('a', i),
      );
    for (let i = 0; i < RUNS; i += 1)
      run.run(
        id('R', i),
        now,
        now,
        id('C', i),
        i % 50 === 0 ? 'awaiting_approval' : 'succeeded',
        JSON.stringify({ summary: `Summary ${text(i)}` }),
      );
    for (let i = 0; i < EVENTS; i += 1) {
      const r = i % RUNS;
      event.run(
        id('E', i),
        now,
        now,
        id('R', r),
        Math.floor(i / RUNS),
        'message',
        JSON.stringify({
          text: `Message ${text(i)} ${'dolor sit amet '.repeat(10)}${i === 777 ? 'needle-xyzzy' : ''}`,
        }),
      );
    }
    for (let i = 0; i < 2000; i += 1)
      approval.run(
        id('A', i),
        now,
        now,
        id('R', i % RUNS),
        id('C', i % RUNS),
        i % 10 === 0 ? 'pending' : 'approved',
      );
  })();

  const p95 = (v) => [...v].sort((a, b) => a - b)[Math.ceil(v.length * 0.95) - 1];
  const time = async (path) => {
    const start = performance.now();
    const res = await fetch(base + path, { headers: { cookie } });
    await res.arrayBuffer();
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return performance.now() - start;
  };
  const cases = {
    'cards list': '/api/cards?limit=50',
    'cards search hit': '/api/cards?q=charlie%20item&limit=50',
    'cards search miss': '/api/cards?q=nomatchanywhere&limit=50',
    'runs search rare': '/api/runs?q=needle-xyzzy&limit=50',
    'runs search miss': '/api/runs?q=nomatchanywhere&limit=50',
    'runs search common': '/api/runs?q=bravo&limit=50',
    'approvals open': '/api/approvals?open=1',
    'card detail': `/api/cards/${id('C', 5)}`,
  };
  const result = {};
  for (const [name, path] of Object.entries(cases)) {
    await time(path);
    const samples = [];
    for (let i = 0; i < ROUNDS; i += 1) samples.push(await time(path));
    result[name] = Math.round(p95(samples) * 10) / 10;
  }
  const health = [];
  for (let i = 0; i < ROUNDS; i += 1) {
    const search = time('/api/runs?q=nomatchanywhere');
    health.push(await time('/health'));
    await search;
  }
  result['health during runs search'] = Math.round(p95(health) * 10) / 10;
  console.table(result);
} finally {
  await app.close();
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
}
