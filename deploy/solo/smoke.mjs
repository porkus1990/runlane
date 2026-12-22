import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { runtimePath } from './paths.mjs';
import { releaseMetadataLimit, targetPath, verifyPackageContents } from './inventory.mjs';
import { archiveDigest } from './verify.mjs';

const archive = process.argv[2];
if (!archive || process.argv.length > 3)
  throw new Error('Usage: node deploy/solo/smoke.mjs PATH_TO_SOLO_ARCHIVE');
const windows = process.platform === 'win32';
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
const stage = mkdtempSync(join(tmpdir(), 'runlane-solo-smoke-'));
const app = join(stage, 'isolated app ü');
const data = join(stage, 'isolated data ü');
const systemTools = join(stage, 'system-tools');
const baseEnv = { ...process.env };
for (const key of Object.keys(baseEnv)) {
  if (/^(WERKBANK_|NODE_OPTIONS$|NODE_PATH$|PATH$)/i.test(key)) delete baseEnv[key];
}
const env = {
  ...baseEnv,
  PATH: systemTools,
  WERKBANK_DATA: data,
  WERKBANK_PORT: String(port),
  WERKBANK_LOG_LEVEL: 'debug',
  WERKBANK_BACKUP: '0',
};

function run(args, overrides = {}) {
  const command = windows ? (process.env.ComSpec ?? 'cmd.exe') : join(app, 'runlane');
  const parameters = windows ? ['/d', '/c', 'call', join(app, 'runlane.cmd'), ...args] : args;
  return exec(command, parameters, {
    encoding: 'utf8',
    env: { ...env, ...overrides },
    cwd: stage,
    timeout: 45_000,
  });
}

try {
  mkdirSync(app);
  mkdirSync(systemTools);
  if (!windows) {
    const dirname = execFileSync('/bin/sh', ['-c', 'command -v dirname'], {
      encoding: 'utf8',
    }).trim();
    copyFileSync(dirname, join(systemTools, 'dirname'));
  }
  const location = resolve(archive);
  assert.ok(statSync(location + '.json').size <= releaseMetadataLimit);
  const release = JSON.parse(readFileSync(location + '.json', 'utf8'));
  assert.equal(release.platform, process.platform);
  assert.equal(release.arch, process.arch);
  assert.equal(release.sha256, await archiveDigest(location));
  assert.equal(release.archive_bytes, statSync(location).size);
  execFileSync('tar', ['-xf', location, '-C', app], { stdio: 'inherit' });
  verifyPackageContents(app, release);
  const runtime = runtimePath(app);
  const bundledNode = await exec(runtime, ['--version'], { env, cwd: stage });
  assert.equal(bundledNode.stdout.trim(), 'v' + release.node);
  const runner = await exec(runtime, ['apps/runner/dist/werkbank-runner.mjs', '--version'], {
    env,
    cwd: app,
  });
  assert.equal(runner.stdout.trim(), release.runner_version);

  const marker = join(app, targetPath);
  const targetBytes = readFileSync(marker);
  const wrongArchitecture = process.arch === 'x64' ? 'arm64' : 'x64';
  writeFileSync(marker, JSON.stringify({ ...JSON.parse(targetBytes), arch: wrongArchitecture }));
  try {
    await assert.rejects(run(['start', '--no-browser']), /Runlane package is for/);
    assert.equal(existsSync(data), false, 'An incompatible package must leave data untouched.');
  } finally {
    writeFileSync(marker, targetBytes);
  }

  assert.match((await run(['doctor'])).stdout, /git: unavailable/);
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
  const setupRequest = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: setupToken,
      name: 'Solo Smoke',
      email: 'solo-smoke@example.test',
      password: 'Local-smoke-only-123!',
    }),
  };
  const setup = await fetch(origin + '/api/auth/setup', setupRequest);
  assert.equal(setup.status, 201);
  assert.equal((await fetch(origin + '/api/auth/setup', setupRequest)).status, 409);
  const cookie = setup.headers
    .getSetCookie()
    .map((entry) => entry.split(';', 1)[0])
    .join('; ');
  const runnerPackage = await fetch(origin + '/api/runners/package', {
    headers: { Cookie: cookie },
  });
  assert.equal(runnerPackage.status, 200);
  const bundle = await runnerPackage.json();
  assert.equal(bundle.available, true);
  assert.equal(bundle.version, release.runner_version);
  assert.deepEqual(await (await fetch(origin + '/api/auth/status')).json(), {
    setup_required: false,
  });
  const checked = await fetch(`http://127.0.0.1:${controlPort}/open`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal((await checked.json()).setupToken, undefined);
  if (process.platform === 'linux') {
    await assert.rejects(run(['start'], { WSL_DISTRO_NAME: 'simulated-no-interop' }), (error) =>
      error.stderr.includes(`Open ${origin} manually.`),
    );
    await assert.rejects(run(['service', 'install']), (error) =>
      error.stderr.includes('Use runlane start to start manually.'),
    );
    assert.match((await run(['status'])).stdout, /Runlane is healthy/);
  }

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
    `Solo smoke passed on ${process.platform}/${process.arch} (bundled Node ${release.node}, runner ${runner.stdout.trim()}, revision ${release.revision}).`,
  );
} catch (error) {
  console.error(error.message);
  console.error(`Inspection files: ${stage}`);
  process.exitCode = 1;
} finally {
  await run(['stop']).catch(() => {});
  if (!process.exitCode) rmSync(stage, { recursive: true, force: true });
}
