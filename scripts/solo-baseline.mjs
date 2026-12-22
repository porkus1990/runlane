#!/usr/bin/env node
/** Repeatable, local check. Only synthetic credentials. Keep all failed checks in the report. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = resolve(root, process.argv[2] ?? 'test-results/solo-baseline');
mkdirSync(dirname(out), { recursive: true });
if (existsSync(out)) {
  throw new Error(`Evidence already exists in ${out}; choose a new attempt directory`);
}
// The exclusive directory creation also prevents simultaneous attempts sharing an output.
mkdirSync(out);
const prior = JSON.parse(readFileSync(resolve(root, 'docs/reference/measurements.json'), 'utf8'));
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout?.trim();
const browser = process.env.CHROMIUM_PATH;
const browserVersion = browser ? spawnSync(browser, ['--version'], { encoding: 'utf8' }) : null;
const journal = JSON.parse(
  readFileSync(resolve(root, 'packages/db/drizzle/meta/_journal.json'), 'utf8'),
);
const manifest = {
  generatedAt: new Date().toISOString(),
  source: { revision: git('rev-parse', 'HEAD'), dirty: git('status', '--short') || false },
  runtime: {
    node: process.version,
    nodeRequired: JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).engines.node,
    platform: process.platform,
    arch: process.arch,
    lockfile: {
      file: 'pnpm-lock.yaml',
      sha256: existsSync(resolve(root, 'pnpm-lock.yaml'))
        ? createHash('sha256')
            .update(readFileSync(resolve(root, 'pnpm-lock.yaml')))
            .digest('hex')
        : null,
    },
    chromium: browserVersion?.stdout?.trim() || null,
    migration: journal.entries.at(-1)?.tag ?? null,
    chromiumCache: existsSync(resolve(root, 'node_modules/.cache/ms-playwright'))
      ? 'present'
      : 'absent',
    dataFormat: 'SQLite; isolated app fixtures; schema version recorded by application migrations',
  },
  fixture: {
    suite: 'apps/server/src/solo-team.test.ts',
    projects: 2,
    memberAccounts: 2,
    runners: 2,
    executors: 'fake',
  },
  historicMeasurements: {
    file: 'docs/reference/measurements.json',
    rows: prior.length,
    totalDifferences: prior.reduce((sum, row) => sum + row.different, 0),
  },
  checks: [],
};
const node = process.execPath;
const run = (id, cmd, args, cwd = root) => {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    timeout: 900000,
    maxBuffer: 16000000,
  });
  const text = (result.stdout ?? '') + (result.stderr ?? '') + (result.error?.message ?? '');
  writeFileSync(resolve(out, id + '.log'), text);
  const status = result.status === 0 ? 'passed' : 'failed';
  manifest.checks.push({
    id,
    status,
    exit: result.status,
    signal: result.signal,
    log: id + '.log',
  });
  writeFileSync(
    resolve(out, id + '.json'),
    JSON.stringify(manifest.checks.at(-1), null, 2) + '\n',
    { flag: 'wx' },
  );
  console.log(id, status);
  if (status === 'failed') process.exitCode = 1;
  return status === 'passed';
};
if (browserVersion && browserVersion.status !== 0) {
  manifest.checks.push({
    id: 'browser',
    status: 'failed',
    reason: 'Configured Chromium is unavailable',
  });
  writeFileSync(resolve(out, 'baseline.json'), JSON.stringify(manifest, null, 2) + '\n', {
    flag: 'wx',
  });
  process.exit(1);
}
run('fixture', node, [
  'node_modules/vitest/vitest.mjs',
  'run',
  'apps/server/src/solo-team.test.ts',
  'apps/server/src/diagnostics/example.test.ts',
  'apps/web/src/board/live.test.ts',
  'apps/server/src/backup/rehearsal.test.ts',
  '--testTimeout=45000',
  '--maxWorkers=2',
]);
run('measurements', node, ['scripts/measure-board.mjs']);
if (run('build', node, ['node_modules/vite/bin/vite.js', 'build'], resolve(root, 'apps/web'))) {
  run('images', node, [
    'scripts/compare-workspace.mjs',
    'docs/reference/Runlane.html',
    resolve(out, 'images'),
  ]);
  run('pdf', process.env.PYTHON ?? 'python3', [
    'scripts/compare-reference-pdf.py',
    resolve(out, 'images'),
  ]);
} else {
  for (const id of ['images', 'pdf'])
    manifest.checks.push({ id, status: 'skipped', reason: 'build failed' });
}
writeFileSync(resolve(out, 'baseline.json'), JSON.stringify(manifest, null, 2) + '\n');
