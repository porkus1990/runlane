import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { runtimePath } from './paths.mjs';

const archive = process.argv[2];
if (!archive || process.argv.length > 3)
  throw new Error('Usage: node deploy/solo/smoke.mjs PATH_TO_SOLO_ARCHIVE');
const stage = mkdtempSync(join(tmpdir(), 'runlane-solo-smoke-'));
const app = join(stage, 'isolated app');
const data = join(stage, 'isolated data');
const exec = promisify(execFile);

async function listener() {
  const server = createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

const listenerForPort = await listener();
const port = listenerForPort.address().port;
await new Promise((resolve) => listenerForPort.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const baseEnv = { ...process.env };
for (const key of Object.keys(baseEnv)) if (key.startsWith('WERKBANK_')) delete baseEnv[key];
const env = {
  ...baseEnv,
  WERKBANK_DATA: data,
  WERKBANK_PORT: String(port),
  WERKBANK_LOG_LEVEL: 'debug',
  WERKBANK_BACKUP: '0',
};

function run(args, overrides = {}) {
  const windows = process.platform === 'win32';
  const command = windows ? runtimePath(app) : join(app, 'runlane');
  const parameters = windows ? [join(app, 'deploy', 'solo', 'launch.mjs'), ...args] : args;
  return exec(command, parameters, {
    encoding: 'utf8',
    env: { ...env, ...overrides },
    cwd: stage,
    timeout: 45_000,
  });
}

try {
  mkdirSync(app);
  execFileSync('tar', ['-xf', resolve(archive), '-C', app], { stdio: 'inherit' });
  const launch = await run(['start', '--no-browser']);
  assert.match(launch.stdout, /Runlane is healthy/);
  const statePath = join(data, 'solo-launch.json');
  const initial = readFileSync(statePath, 'utf8');
  await run(['start', '--no-browser']);
  assert.equal(readFileSync(statePath, 'utf8'), initial);

  const web = await fetch(origin, { headers: { Accept: 'text/html' } });
  assert.equal(web.status, 200);
  assert.match(await web.text(), /<!doctype html>/i);
  assert.deepEqual(await (await fetch(origin + '/api/auth/status')).json(), {
    setup_required: true,
  });

  const { port: controlPort, token } = JSON.parse(initial);
  const control = await fetch(`http://127.0.0.1:${controlPort}/open`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(control.status, 200);
  const { setupToken } = await control.json();
  assert.ok(setupToken?.length >= 16, 'The daemon should receive the setup token through IPC.');
  assert.equal(
    readFileSync(join(data, 'solo.log'), 'utf8').includes(setupToken),
    false,
    'The setup token must be absent from logs.',
  );
  assert.equal(
    initial.includes(setupToken),
    false,
    'The setup token must be absent from persisted state.',
  );
  const setup = await fetch(origin + '/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: setupToken,
      name: 'Solo Smoke',
      email: 'solo-smoke@example.test',
      password: 'Local-smoke-only-123!',
    }),
  });
  assert.equal(setup.status, 201);
  assert.deepEqual(await (await fetch(origin + '/api/auth/status')).json(), {
    setup_required: false,
  });
  const checked = await fetch(`http://127.0.0.1:${controlPort}/open`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal((await checked.json()).setupToken, undefined);

  const occupied = await listener();
  try {
    const usedPort = String(occupied.address().port);
    await assert.rejects(
      run(['start', '--no-browser'], {
        WERKBANK_PORT: usedPort,
        WERKBANK_DATA: join(stage, 'occupied data'),
      }),
      (error) => error.stderr.includes('port ' + usedPort),
    );
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
  }

  await run(['stop']);
  await assert.rejects(run(['status']));
  await assert.rejects(run(['runner', 'setup']), (error) =>
    error.stderr.includes('Start Runlane first'),
  );
  assert.ok(existsSync(join(data, 'werkbank.db')));
  await run(['start', '--no-browser']);
  assert.deepEqual(await (await fetch(origin + '/api/auth/status')).json(), {
    setup_required: false,
  });
  await run(['stop']);
  assert.ok(existsSync(join(data, 'werkbank.db')));
  console.log(
    `Solo smoke passed on ${process.platform}/${process.arch} (Node ${process.versions.node}).`,
  );
} catch (error) {
  console.error(error.message);
  console.error(`Inspection files: ${stage}`);
  process.exitCode = 1;
} finally {
  await run(['stop']).catch(() => {});
  if (!process.exitCode) rmSync(stage, { recursive: true, force: true });
}
