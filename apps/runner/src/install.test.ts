import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderUnit, runInstall, type InstallDeps } from './install.ts';
import { takeTokenFile } from './token-file.ts';

let root: string;
let calls: string[][];
let output: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'werkbank-install-'));
  calls = [];
  output = [];
  writeFileSync(join(root, 'runner.mjs'), '// program');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function deps(patch: Partial<InstallDeps> = {}): InstallDeps {
  return {
    env: { PATH: '/usr/bin:relative:/opt/my tools:/usr/bin', WERKBANK_RUNNER_TOKEN: 'wb_secret' },
    home: root,
    platform: 'linux',
    node: '/usr/bin/node',
    program: join(root, 'runner.mjs'),
    askToken: async () => null,
    systemctl: (args) => void calls.push(args),
    log: (line) => output.push(line),
    ...patch,
  };
}

const read = (path: string) => readFileSync(join(root, path), 'utf8');
const mode = (path: string) => statSync(join(root, path)).mode & 0o777;

test('writes program, private token file and unit, then enables the service', async () => {
  await runInstall(['--server', 'https://werkbank.example', '--resource', 'gradle=1'], deps());
  const unit = read('.config/systemd/user/werkbank-runner.service');
  expect(unit).toContain(`"${root}/.local/share/werkbank-runner/werkbank-runner.mjs" "runner"`);
  expect(unit).toContain(`"--token-file" "${root}/.config/werkbank-runner/token"`);
  expect(unit).toContain('"--resource" "gradle=1"');
  expect(unit).toContain('Environment="PATH=/usr/bin:/opt/my tools"');
  expect(unit).not.toContain('wb_secret');
  expect(output.join()).not.toContain('wb_secret');
  expect(read('.config/werkbank-runner/token')).toBe('wb_secret\n');
  expect(mode('.config/werkbank-runner/token')).toBe(0o600);
  expect(mode('.config/werkbank-runner')).toBe(0o700);
  expect(calls.map((c) => c[0])).toEqual(['daemon-reload', 'enable', 'restart']);
});

test('a second install keeps the token; --no-start leaves systemd alone', async () => {
  const args = ['--server', 'http://localhost:4317', '--no-start'];
  await runInstall(args, deps());
  await runInstall(args, deps({ env: {} }));
  expect(read('.config/werkbank-runner/token')).toBe('wb_secret\n');
  expect(calls).toEqual([]);
});

test('asks for the token; refuses it as an argument and missing input', async () => {
  const server = ['--server', 'http://localhost:4317', '--no-start'];
  await expect(runInstall([...server, '--token', 'wb_x'], deps())).rejects.toThrow('--token');
  await expect(runInstall(server, deps({ env: {} }))).rejects.toThrow('Kein Token');
  await runInstall(server, deps({ env: {}, askToken: async () => ' wb_asked ' }));
  expect(read('.config/werkbank-runner/token')).toBe('wb_asked\n');
  await expect(runInstall([], deps())).rejects.toThrow('--server');
  await runInstall(['--help'], deps());
  expect(output.at(-1)).toContain('Verwendung');
  await expect(runInstall(server, deps({ platform: 'win32' }))).rejects.toThrow('.ps1');
});

test('escapes quotes, specifiers and variables in the unit', () => {
  const unit = renderUnit({ command: ['a "b" %h $HOME'], path: '/x%y', envFile: '/e%f' });
  expect(unit).toContain('ExecStart="a \\"b\\" %%h $$HOME"');
  expect(unit).toContain('Environment="PATH=/x%%y"');
  expect(unit).toContain('EnvironmentFile=-/e%%f');
  expect(() => renderUnit({ command: ['a\nb'], path: '', envFile: '' })).toThrow();
});

test('--token-file fills the environment and leaves the other arguments', () => {
  writeFileSync(join(root, 'token'), 'wb_file\n');
  const argv = ['node', 'x', 'runner', '--token-file', join(root, 'token'), '--label', 'pc'];
  const env: Record<string, string> = {};
  takeTokenFile(argv, env);
  expect(argv).toEqual(['node', 'x', 'runner', '--label', 'pc']);
  expect(env.WERKBANK_RUNNER_TOKEN).toBe('wb_file');
  expect(() => takeTokenFile(['--token-file', join(root, 'missing')], env)).toThrow('nicht lesbar');
});
