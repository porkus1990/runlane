/** The single-file build starts on its own and serves as the guard hook. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { RUNNER_VERSION } from '@werkbank/runner-core/version';

const root = mkdtempSync(join(tmpdir(), 'werkbank-build-'));
const bundle = join(root, 'werkbank-runner.mjs');

beforeAll(() => {
  execFileSync(process.execPath, [fileURLToPath(new URL('../build.ts', import.meta.url)), bundle]);
}, 30_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(args: string[], input = '') {
  return spawnSync(process.execPath, [bundle, ...args], {
    cwd: root,
    input,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
}

test('runs outside the repository', () => {
  expect(run(['--version']).stdout.trim()).toBe(RUNNER_VERSION);
  expect(run(['--help'])).toMatchObject({ status: 0 });
  expect(run(['runner'])).toMatchObject({ status: 1 });
  expect(run(['runner']).stderr).toContain('--server');
});

test('blocks a push as guard hook and lets harmless commands through', () => {
  const hook = (command: string) =>
    run(['guard-hook'], JSON.stringify({ tool_input: { command } }));
  expect(hook('sh -c "git push origin main"').status).toBe(2);
  expect(hook('git status').status).toBe(0);
});
