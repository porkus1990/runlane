import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { packageRoot, runtimePath } from './paths.mjs';

export function setupRunner(config, { repair = false, login } = {}) {
  if (login && process.platform !== 'win32')
    throw new Error('The guided account sign-in is available in the Windows Solo package.');
  if (!['runlane.db', 'werkbank.db'].some((name) => existsSync(join(config.dataDir, name))))
    throw new Error(
      'Start Runlane first. The runner setup needs the private server data directory.',
    );
  const runtime = runtimePath();
  const bundle = join(packageRoot, 'apps', 'runner', 'dist', 'runlane-runner.mjs');
  if (login) {
    console.log(
      `Open ${login} sign-in under the runner account. Confirm the operating system prompt.`,
    );
  } else {
    console.log('Set up a separate runner account. Confirm the operating system prompt.');
    console.log(
      'Keep this window open and confirm the device code in Runlane → Settings → Runners.',
    );
  }
  let command;
  let args;
  if (process.platform === 'win32') {
    command = 'powershell.exe';
    args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(packageRoot, 'deploy', 'windows', 'install-runner.ps1'),
      '-Server',
      config.origin,
      '-Program',
      bundle,
      '-Node',
      runtime,
      '-PrivateDirectory',
      config.dataDir,
    ];
    if (repair) args.push('-RePair');
    if (login) args.push('-Login', login);
  } else {
    const script = join(packageRoot, 'deploy', 'solo', 'setup-runner.sh');
    const pkexec =
      process.platform === 'linux' &&
      (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) &&
      ['/usr/bin/pkexec', '/bin/pkexec'].find(existsSync);
    command = pkexec || '/usr/bin/sudo';
    args = ['/bin/bash', script, config.origin, config.dataDir, runtime, bundle];
    if (repair) args.push('--re-pair');
  }
  const child = spawnSync(command, args, { stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0)
    throw new Error(`Runner setup did not complete (${child.status ?? child.signal}).`);
}
