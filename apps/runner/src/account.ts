import {
  accessSync,
  closeSync,
  constants,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  readdirSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const MARKER = '/etc/runlane/runner-account';
const ADMIN_ERROR =
  'Ein getrenntes Runner-Konto fehlt oder hat Zugriff auf geschützte Daten. Öffne die Runner-Einrichtung auf diesem Gerät.';

export function below(root: string, value: string): boolean {
  const child = relative(root, value);
  return child !== '' && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
}

/** Provisioned by the administrator, then checked again on every service start. */
export function runnerAccount(home: string): { home: string; projects: string } {
  try {
    if (process.platform === 'win32') return windowsAccount();
    const account = userInfo();
    const marker = lstatSync(MARKER);
    const config = lstatSync(dirname(MARKER));
    if (
      marker.uid !== 0 ||
      !marker.isFile() ||
      (marker.mode & 0o022) !== 0 ||
      config.uid !== 0 ||
      !config.isDirectory() ||
      (config.mode & 0o022) !== 0
    )
      throw new Error();
    const [identity, ...protectedPaths] = readFileSync(MARKER, 'utf8').trim().split('\n');
    const [uid, gid, managedHome] = identity?.split(':') ?? [];
    const directory = lstatSync(home);
    if (
      account.uid <= 0 ||
      process.getuid?.() !== account.uid ||
      String(account.uid) !== uid ||
      String(account.gid) !== gid ||
      process
        .getgroups?.()
        .some(
          (group) =>
            group !== account.gid && !(process.platform === 'darwin' && [12, 61].includes(group)),
        ) ||
      ['/run/docker.sock', '/run/podman.sock', '/var/run/docker.sock'].some((path) =>
        accessible(path, constants.W_OK),
      ) ||
      !protectedPaths.length ||
      protectedPaths.some(
        (path) =>
          !isAbsolute(path) || accessible(path, constants.R_OK) || accessible(path, constants.X_OK),
      ) ||
      !directory.isDirectory() ||
      directory.uid !== account.uid ||
      (directory.mode & 0o077) !== 0 ||
      account.homedir !== home ||
      managedHome !== home ||
      realpathSync(home) !== home
    )
      throw new Error();
    const projects = resolve(home, 'projects');
    const shared = lstatSync(projects);
    if (!shared.isDirectory() || shared.uid !== account.uid || (shared.mode & 0o022) !== 0) {
      throw new Error();
    }
    if (process.platform === 'linux') checkWsl();
    return { home, projects };
  } catch {
    throw new Error(ADMIN_ERROR);
  }
}

function windowsAccount() {
  if (userInfo().username.toLowerCase() !== 'runlanerunner') throw new Error();
  const system = resolve(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const whoami = (action: string) =>
    execFileSync(resolve(system, 'whoami.exe'), [action, '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
    });
  const directory = resolve(process.env.ProgramFiles ?? 'C:\\Program Files', 'Runlane Runner');
  const file = resolve(directory, 'account.json');
  if (!lstatSync(file).isFile() || !lstatSync(directory).isDirectory()) throw new Error();
  const { sid, protectedPaths } = JSON.parse(readFileSync(file, 'utf8')) as {
    sid: string;
    protectedPaths: string[];
  };
  if (
    !/^S-1-5-21-(?:\d+-){3}\d+$/.test(sid) ||
    !whoami('/user').includes(`"${sid}"`) ||
    /S-1-5-32-544|docker-users/i.test(whoami('/groups')) ||
    !Array.isArray(protectedPaths) ||
    protectedPaths.length === 0 ||
    protectedPaths.some((path) => !isAbsolute(path) || readableOnWindows(path))
  )
    throw new Error();
  const home = resolve(directory, 'state');
  const projects = resolve(home, 'projects');
  if (![home, projects].every((path) => lstatSync(path).isDirectory())) throw new Error();
  return { home, projects };
}

function readableOnWindows(path: string) {
  const allowed = (probe: () => void) => {
    try {
      probe();
      return true;
    } catch (error) {
      return !['EACCES', 'EPERM', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '');
    }
  };
  return (
    allowed(() => readdirSync(path)) ||
    ['runlane.db', 'werkbank.db', 'master.key', 'solo-launch.json'].some((name) =>
      allowed(() => closeSync(openSync(resolve(path, name), 'r'))),
    )
  );
}

function checkWsl() {
  if (!/microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'))) return;
  const interop = readdirSync('/proc/sys/fs/binfmt_misc').some((name) =>
    name.startsWith('WSLInterop'),
  );
  if (interop || /\bdrvfs\b|\baname=drvfs\b/.test(readFileSync('/proc/mounts', 'utf8'))) {
    throw new Error(ADMIN_ERROR);
  }
}

function accessible(path: string, mode: number) {
  try {
    accessSync(path, mode);
    return true;
  } catch {
    return false;
  }
}

export function assertPrivatePath(
  home: string,
  path: string,
  options: { mayBeAbsent?: boolean } = {},
) {
  if (!below(home, path)) throw new Error('Das Arbeitsverzeichnis muss im Runner-Konto liegen.');
  const parts = relative(home, path).split(sep);
  let current = home;
  for (const part of parts) {
    current = resolve(current, part);
    try {
      const entry = lstatSync(current);
      if (
        !entry.isDirectory() ||
        (process.platform !== 'win32' &&
          (entry.uid !== process.getuid?.() || (entry.mode & 0o022) !== 0))
      ) {
        throw new Error();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && options.mayBeAbsent) return;
      throw new Error('Arbeitsverzeichnis fehlt oder ist nicht geschützt.', { cause: error });
    }
  }
}
