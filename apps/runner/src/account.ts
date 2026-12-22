import { accessSync, constants, lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const MARKER = '/etc/runlane/runner-account';
const ADMIN_ERROR =
  'Ein getrenntes Runner-Konto fehlt oder hat zu viele Rechte. Richte es mit deploy/enterprise/runner-account.sh ein.';

export function below(root: string, value: string): boolean {
  const child = relative(root, value);
  return child !== '' && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
}

/** Provisioned by the administrator, then checked again on every service start. */
export function runnerAccount(home: string): { home: string; projects: string } {
  try {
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
      process.getgroups?.().some((group) => group !== account.gid) ||
      ['docker', 'podman'].some((runtime) => accessible(`/run/${runtime}.sock`, constants.W_OK)) ||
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
    checkWsl();
    return { home, projects };
  } catch {
    throw new Error(ADMIN_ERROR);
  }
}

function checkWsl() {
  if (!/microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'))) return;
  const interop = readdirSync('/proc/sys/fs/binfmt_misc').some((name) =>
    name.startsWith('WSLInterop'),
  );
  if (interop || /\bdrvfs\b/.test(readFileSync('/proc/mounts', 'utf8'))) {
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
      if (!entry.isDirectory() || entry.uid !== process.getuid?.() || (entry.mode & 0o022) !== 0) {
        throw new Error();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && options.mayBeAbsent) return;
      throw new Error('Arbeitsverzeichnis fehlt oder ist nicht geschützt.', { cause: error });
    }
  }
}
