import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderUnit, runInstall, runUnpair, type InstallDeps } from './install.ts';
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
    checkAccount: () => ({ home: root, projects: join(root, 'projects') }),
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
  await expect(runInstall([...server, '--manual-token'], deps({ env: {} }))).rejects.toThrow(
    'Kein Token',
  );
  await runInstall(
    [...server, '--manual-token'],
    deps({ env: {}, askToken: async () => ' wb_asked ' }),
  );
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

test('stores a paired access privately before confirmation, reuses it on restart, renews and revokes', async () => {
  const credentials = '.config/werkbank-runner/credential';
  const pending = '.config/werkbank-runner/pairing-pending';
  const token = (index: number) => 'wbp_' + String(index).repeat(43);
  const revoked: string[] = [];
  let generation = 0;
  const installDeps = deps({
    env: { PATH: '/usr/bin' },
    pollInterval: 0,
    checkAccount: () => ({ home: root, projects: join(root, 'projects') }),
    fetcher: async (target, init) => {
      switch (new URL(String(target)).pathname.split('/').at(-1)) {
        case 'start':
          generation++;
          return Response.json(
            {
              code: 'ABCD-EFGH',
              device_secret: 'wbd_' + String(generation).repeat(43),
              expires_at: new Date(Date.now() + 300_000).toISOString(),
            },
            { status: 201 },
          );
        case 'poll':
          return Response.json({ token: token(generation) });
        case 'confirm':
          expect(mode(pending)).toBe(0o600);
          expect(JSON.parse(read(pending)).token).toBe(token(generation));
          return Response.json({ expires_at: new Date(Date.now() + 3_600_000).toISOString() });
        case 'session':
          revoked.push(new Headers(init?.headers).get('authorization')!);
          return new Response(null, { status: 204 });
        default:
          throw new Error('Unexpected mocked route');
      }
    },
  });
  const args = ['--server', 'https://werkbank.example', '--no-start'];
  await runInstall(args, installDeps);
  expect(mode(credentials)).toBe(0o600);
  expect(JSON.parse(read(credentials)).token).toBe(token(1));
  expect(output.join()).not.toContain(token(1));
  const unit = read('.config/systemd/user/werkbank-runner.service');
  expect(unit).toContain('--credential-file');
  expect(unit).toContain('NoNewPrivileges=true');
  expect(unit).not.toContain(token(1));
  await runInstall(args, installDeps);
  expect(generation).toBe(1);
  await runInstall([...args, '--re-pair'], installDeps);
  expect(JSON.parse(read(credentials)).token).toBe(token(2));
  expect(revoked).toEqual([`Bearer ${token(1)}`]);
  await runUnpair(installDeps);
  expect(revoked).toEqual([`Bearer ${token(1)}`, `Bearer ${token(2)}`]);
  expect(existsSync(join(root, credentials))).toBe(false);
  expect(calls.at(-1)).toEqual(['disable', '--now', 'werkbank-runner.service']);
});

test('refuses remote cleartext server addresses even for manually supplied secrets', async () => {
  await expect(
    runInstall(['--server', 'http://runner.example', '--manual-token'], deps()),
  ).rejects.toThrow('HTTPS');
  expect(calls).toEqual([]);
  expect(existsSync(join(root, '.config/werkbank-runner/token'))).toBe(false);
});

test.each(['darwin', 'win32'] as const)(
  'native %s enrollment leaves service installation to the OS helper',
  async (platform) => {
    const token = 'wbp_' + 't'.repeat(43);
    const responses = [
      Response.json(
        {
          code: 'ABCD-EFGH',
          device_secret: 'wbd_' + 's'.repeat(43),
          expires_at: new Date(Date.now() + 300_000).toISOString(),
        },
        { status: 201 },
      ),
      Response.json({ token }),
      Response.json({ expires_at: new Date(Date.now() + 3_600_000).toISOString() }),
    ];
    await runInstall(
      ['--desktop-service', '--server', 'http://127.0.0.1:4317'],
      deps({
        platform,
        env: { XDG_CONFIG_HOME: '/outside-the-runner-home' },
        pollInterval: 0,
        fetcher: async () => responses.shift()!,
      }),
    );
    expect(JSON.parse(read('.config/werkbank-runner/credential')).token).toBe(token);
    expect(calls).toEqual([]);
    expect(existsSync(join(root, '.config/systemd'))).toBe(false);
    expect(output.join()).not.toContain(token);
  },
);
