import { fork, spawn, spawnSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { machine } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { packageRoot, soloConfig } from './paths.mjs';
import { service } from './service.mjs';
import { setupRunner } from './runner.mjs';
import { prepareWindowsLinks } from './windows-links.mjs';
import { targetPath } from './inventory.mjs';

const launch = fileURLToPath(import.meta.url);
const START_TIME = 30_000;
const STOP_TIME = 15_000;

function readState({ statePath }) {
  try {
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    if (
      /^[A-Za-z0-9_-]{43}$/.test(state.token) &&
      Number.isInteger(state.port) &&
      state.port > 0 &&
      state.port <= 65535
    )
      return state;
  } catch {
    // Missing or incomplete control state is treated as stopped.
  }
  return null;
}

async function control(config, operation = 'status') {
  const state = readState(config);
  if (!state) return null;
  try {
    const response = await fetch(`http://127.0.0.1:${state.port}/${operation}`, {
      method: operation === 'stop' ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${state.token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    });
    if (response.ok) {
      const payload = await response.json();
      if (operation === 'stop' || /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(payload.origin))
        return payload;
    }
  } catch {
    // The launcher may have stopped before removing its state file.
  }
  return null;
}

function authorized(header, token) {
  const actual = Buffer.from(header ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function resource(origin, path) {
  const response = await fetch(origin + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(1000),
  });
  if (!response.ok) throw new Error(`Local server returned HTTP ${response.status}`);
  return response.json();
}

function environment(config) {
  const revisionPath = join(packageRoot, 'deploy', 'solo', 'revision');
  const revision = existsSync(revisionPath) ? readFileSync(revisionPath, 'utf8').trim() : undefined;
  return {
    ...process.env,
    NODE_ENV: 'production',
    WERKBANK_REVISION: revision ?? process.env.WERKBANK_REVISION,
    WERKBANK_SOLO_LAUNCHER: '1',
    WERKBANK_TEAM: '0',
    WERKBANK_EMBEDDED_RUNNER: '0',
    WERKBANK_LOG_LEVEL: process.env.WERKBANK_LOG_LEVEL || 'error',
    WERKBANK_HOST: '127.0.0.1',
    WERKBANK_PORT: String(config.port),
    WERKBANK_PUBLIC_URL: config.origin,
    WERKBANK_DATA: config.dataDir,
    WERKBANK_WEB_DIST: join(packageRoot, 'apps', 'web', 'dist'),
    WERKBANK_RUNNER_DIST: join(packageRoot, 'apps', 'runner', 'dist', 'werkbank-runner.mjs'),
  };
}

async function foreground(config) {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  if (await control(config)) return;
  const child = fork(join(packageRoot, 'apps', 'server', 'src', 'main.ts'), ['serve'], {
    cwd: packageRoot,
    execArgv: [],
    env: environment(config),
    windowsHide: true,
  });
  const exited = new Promise((resolve) => {
    child.once('exit', (code) => resolve(code ?? 1));
    child.once('error', () => resolve(1));
  });
  const ready = new Promise((resolve) => {
    child.on('message', (message) => {
      if (message?.type === 'solo-ready') resolve(message);
    });
  });
  let stopping = false;
  let stopTimer;
  const shutDown = () => {
    if (stopping) return;
    stopping = true;
    if (child.connected) child.send({ type: 'solo-stop' }, () => {});
    stopTimer = setTimeout(() => child.kill('SIGTERM'), STOP_TIME);
    stopTimer.unref();
  };
  process.on('SIGINT', shutDown);
  process.on('SIGTERM', shutDown);

  const startup = new AbortController();
  const result = await Promise.race([
    ready,
    exited.then((code) => ({ code })),
    sleep(START_TIME - 2000, { code: 1 }, { signal: startup.signal }),
  ]);
  startup.abort();
  if ('code' in result || stopping) {
    shutDown();
    await exited;
    clearTimeout(stopTimer);
    process.exitCode = 'code' in result ? result.code || 1 : 0;
    return;
  }

  let setupToken = result.setupToken;
  const token = randomBytes(32).toString('base64url');
  const listener = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json');
    if (!authorized(request.headers.authorization, token)) {
      response.writeHead(401).end('{}');
      return;
    }
    if (request.method === 'POST' && request.url === '/stop') {
      response.end('{}');
      shutDown();
      return;
    }
    if (request.method !== 'GET' || !['/status', '/open'].includes(request.url)) {
      response.writeHead(404).end('{}');
      return;
    }
    void (async () => {
      let healthy;
      try {
        healthy = !stopping && (await resource(config.origin, '/health')).status === 'ok';
        if (healthy && request.url === '/open' && setupToken) {
          if (!(await resource(config.origin, '/api/auth/status')).setup_required)
            setupToken = null;
        }
      } catch {
        healthy = false;
      }
      response.end(
        JSON.stringify({
          origin: config.origin,
          healthy,
          ...(healthy && request.url === '/open' && setupToken ? { setupToken } : {}),
        }),
      );
    })();
  });
  let temporaryState;
  try {
    await new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', resolve);
    });
    temporaryState = `${config.statePath}.${process.pid}.tmp`;
    writeFileSync(temporaryState, JSON.stringify({ port: listener.address().port, token }), {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(temporaryState, config.statePath);
    const code = await exited;
    process.exitCode = stopping ? 0 : code || 1;
  } catch (error) {
    shutDown();
    await exited;
    throw error;
  } finally {
    listener.close();
    clearTimeout(stopTimer);
    if (temporaryState) rmSync(temporaryState, { force: true });
    if (readState(config)?.token === token) rmSync(config.statePath, { force: true });
  }
}

async function start(config, openBrowser) {
  let running = await control(config);
  const log = join(config.dataDir, 'solo.log');
  if (!running?.healthy) {
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    const descriptor = openSync(log, 'a', 0o600);
    let daemon;
    try {
      daemon = spawn(process.execPath, [launch, 'foreground'], {
        cwd: packageRoot,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', descriptor, descriptor],
        env: { ...process.env, WERKBANK_DATA: config.dataDir, WERKBANK_PORT: String(config.port) },
      });
    } finally {
      closeSync(descriptor);
    }
    let spawnError;
    daemon.on('error', (error) => {
      spawnError = error;
    });
    daemon.unref();
    const deadline = Date.now() + START_TIME;
    let exitedAt;
    do {
      await sleep(200);
      if (spawnError) throw spawnError;
      running = await control(config);
      if (daemon.exitCode !== null) exitedAt ??= Date.now();
    } while (
      !running?.healthy &&
      Date.now() < deadline &&
      (!exitedAt || Date.now() - exitedAt < 2000)
    );
  }
  if (!running?.healthy) {
    throw new Error(
      `Runlane could not start on port ${config.port}. Check for another service on this port and review ${log}.`,
    );
  }
  console.log(`Runlane is healthy at ${running.origin}`);
  if (openBrowser) {
    const open = await control(config, 'open');
    if (!open?.healthy) throw new Error('The local server stopped before the browser opened.');
    const url = open.setupToken
      ? `${open.origin}/setup#token=${encodeURIComponent(open.setupToken)}`
      : open.origin;
    openInBrowser(url);
  }
}

function openInBrowser(url) {
  const start = ([program, ...args]) =>
    new Promise((resolve) => {
      const opener = spawn(program, [...args, url], { stdio: 'ignore', windowsHide: true });
      opener.once('error', () => resolve(false));
      opener.once('exit', (code) => resolve(code === 0));
    });
  const commands =
    process.platform === 'win32'
      ? [['rundll32.exe', 'url.dll,FileProtocolHandler']]
      : process.platform === 'darwin'
        ? [['open']]
        : process.env.WSL_DISTRO_NAME
          ? [['wslview'], ['explorer.exe']]
          : [['xdg-open']];
  void (async () => {
    for (const command of commands) if (await start(command)) return;
    console.error(`Browser launch failed. Open ${new URL(url).origin} manually.`);
    process.exitCode = 1;
  })();
}

async function stop(config) {
  if (!(await control(config, 'stop'))) {
    console.log('Runlane is stopped.');
    return;
  }
  const deadline = Date.now() + STOP_TIME + 3000;
  while (Date.now() < deadline) {
    await sleep(200);
    if (!(await control(config))) {
      console.log('Runlane stopped.');
      return;
    }
  }
  throw new Error('Timed out waiting for Runlane to stop.');
}

function doctor() {
  for (const [command, args] of [
    ['git', ['--version']],
    ['codex', ['--version']],
    ['claude', ['--version']],
  ]) {
    const result = spawnSync(command, args, { stdio: 'pipe', windowsHide: true, timeout: 5000 });
    console.log(`${command}: ${result.status === 0 ? 'available' : 'unavailable'}`);
  }
  console.log('Check agent sign-in on the account that runs the runner.');
}

function checkPackageTarget() {
  const marker = join(packageRoot, targetPath);
  if (!existsSync(marker)) return;
  const target = JSON.parse(readFileSync(marker, 'utf8'));
  const host = machine().toLowerCase();
  let nativeArch = { x86_64: 'x64', amd64: 'x64', aarch64: 'arm64', arm64: 'arm64' }[host];
  if (process.platform === 'darwin' && process.arch === 'x64') {
    const arm = spawnSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' });
    if (arm.stdout?.trim() === '1') nativeArch = 'arm64';
  }
  if (
    target.platform !== process.platform ||
    target.arch !== process.arch ||
    target.arch !== nativeArch
  ) {
    throw new Error(
      `Runlane package is for ${target.platform}/${target.arch}. Use the package for ${process.platform}/${nativeArch ?? host}.`,
    );
  }
}

try {
  checkPackageTarget();
  prepareWindowsLinks(packageRoot);
  const [command = 'start', arg, ...rest] = process.argv.slice(2);
  if (command === 'foreground-service') {
    if (!arg || rest.length !== 1) throw new Error('Missing service data directory or port.');
    await foreground(soloConfig({ ...process.env, WERKBANK_DATA: arg, WERKBANK_PORT: rest[0] }));
  } else if (command === 'update') {
    if (!arg || !rest.length || rest.length > (arg === 'trust' ? 1 : 2))
      throw new Error(
        'Use runlane update trust PUBLIC_KEY or runlane update ARCHIVE NEW_DIRECTORY.',
      );
  } else if (command === 'runner' && arg === 'login') {
    if (rest.length !== 1 || !['codex', 'claude'].includes(rest[0]))
      throw new Error('Use runlane runner login codex or runlane runner login claude.');
  } else if (
    rest.length ||
    (arg &&
      command !== 'service' &&
      !(command === 'start' && arg === '--no-browser') &&
      !(command === 'rollback' && arg === '--confirm') &&
      !(command === 'runner' && ['setup', 'repair'].includes(arg)))
  ) {
    throw new Error('Use runlane help for available commands.');
  }
  const config = soloConfig();
  switch (command) {
    case 'foreground-service':
      break;
    case 'foreground':
      await foreground(config);
      break;
    case 'start':
      await start(config, arg !== '--no-browser');
      break;
    case 'stop':
      await stop(config);
      break;
    case 'status': {
      const state = await control(config);
      if (!state?.healthy) process.exitCode = 1;
      console.log(
        state?.healthy
          ? `Runlane is healthy at ${state.origin}`
          : 'Runlane is stopped or unhealthy.',
      );
      break;
    }
    case 'service':
      await service(arg, config, launch, () => stop(config));
      break;
    case 'update': {
      const { pinUpdateKey, stageUpdate } = await import('./update.mjs');
      if (arg === 'trust') {
        console.log(`Publisher key pinned at ${pinUpdateKey(resolve(rest[0]))}.`);
        break;
      }
      const archive = resolve(arg);
      const key = rest.length === 2 ? resolve(rest[0]) : undefined;
      const target = resolve(rest.at(-1));
      const report = await stageUpdate(archive, key, target);
      console.log(`Runlane ${report.to} verified and prepared in ${target}.`);
      console.log(`Rollback snapshot: ${report.snapshot}`);
      console.log(
        'Keep the previous package. Switch autostart to the new package after checking it.',
      );
      break;
    }
    case 'rollback': {
      const { rollback } = await import('./update.mjs');
      rollback(arg === '--confirm');
      break;
    }
    case 'doctor':
      doctor();
      break;
    case 'runner': {
      if (arg === 'login') {
        setupRunner(config, { login: rest[0] });
        break;
      }
      if (!['setup', 'repair'].includes(arg))
        throw new Error('Use runlane runner setup or repair.');
      const state = await control(config);
      if (!state?.healthy)
        throw new Error('Start Runlane first, then open the runner setup again.');
      setupRunner({ ...config, origin: state.origin }, { repair: arg === 'repair' });
      break;
    }
    case 'help':
      console.log(
        'Runlane: start [--no-browser] | stop | status | doctor | service install|uninstall|status\n' +
          '         runner setup|repair | runner login codex|claude (Windows)\n' +
          '         update trust PUBLIC_KEY | update ARCHIVE NEW_DIRECTORY | rollback [--confirm]',
      );
      break;
    default:
      throw new Error('Use runlane help for available commands.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
