#!/usr/bin/env node
/** Repeatable, local check. Only synthetic credentials. Keep all failed checks in the report. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = resolve(root, process.argv[2] ?? 'test-results/solo-baseline');
mkdirSync(out, { recursive: true });
const prior = JSON.parse(readFileSync(resolve(root, 'docs/reference/measurements.json'), 'utf8'));
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout?.trim();
const manifest = {
  generatedAt: new Date().toISOString(),
  source: { revision: git('rev-parse', 'HEAD'), dirty: git('status', '--short') || false },
  runtime: { node: process.version, platform: process.platform, arch: process.arch },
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
  console.log(id, status);
  if (status === 'failed') process.exitCode = 1;
  return status === 'passed';
};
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
