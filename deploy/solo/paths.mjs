import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const packageRoot = fileURLToPath(new URL('../..', import.meta.url));

export function runtimePath(root = packageRoot) {
  return process.platform === 'win32'
    ? join(root, 'runtime', 'node.exe')
    : join(root, 'runtime', 'bin', 'node');
}

export function dataDir(env = process.env) {
  if (env.WERKBANK_DATA) return resolve(env.WERKBANK_DATA);
  const home = homedir();
  if (process.platform === 'win32')
    return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Runlane');
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'Runlane');
  const dataHome =
    env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : join(home, '.local', 'share');
  return join(dataHome, 'runlane');
}

export function soloConfig(env = process.env) {
  const port = Number(env.WERKBANK_PORT || 4317);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Use a port between 1 and 65535.');
  const directory = dataDir(env);
  return {
    port,
    dataDir: directory,
    origin: `http://127.0.0.1:${port}`,
    statePath: join(directory, 'solo-launch.json'),
  };
}
