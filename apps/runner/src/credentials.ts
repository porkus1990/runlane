import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { secureOrigin, type Credential, type PendingCredential } from './pairing.ts';

export function writePrivate(path: string, value: string) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temp, 'wx', 0o600);
    try {
      writeFileSync(fd, value);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
    if (process.platform !== 'win32') {
      const directory = openSync(dirname(path), 'r');
      try {
        // APFS does not allow fsync on directories. The private file itself is already synced.
        fsyncSync(directory);
      } catch (error) {
        if (process.platform !== 'darwin' || (error as NodeJS.ErrnoException).code !== 'EINVAL')
          throw error;
      } finally {
        closeSync(directory);
      }
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

function readPrivate(path: string): string | null {
  let fd;
  try {
    if (process.platform === 'win32' && !lstatSync(path).isFile()) throw new Error();
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('Zugangsdatei kann nicht sicher geöffnet werden.', { cause: error });
  }
  try {
    const file = fstatSync(fd);
    if (
      !file.isFile() ||
      (process.platform !== 'win32' &&
        (file.uid !== process.getuid?.() || (file.mode & 0o077) !== 0)) ||
      file.size > 4096
    ) {
      throw new Error('Zugangsdatei ist nicht ausreichend geschützt.');
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function readStored(path: string): Record<string, unknown> | null {
  const stored = readPrivate(path);
  if (!stored) return null;
  try {
    const value = JSON.parse(stored) as Record<string, unknown>;
    if (
      typeof value.server !== 'string' ||
      secureOrigin(value.server) !== value.server ||
      typeof value.token !== 'string' ||
      !/^wbp_[\w-]{43}$/.test(value.token)
    )
      throw new Error();
    return value;
  } catch {
    throw new Error('Die gespeicherten Runner-Zugangsdaten sind ungültig.');
  }
}

export function readCredential(path: string): Credential | null {
  const value = readStored(path);
  if (!value) return null;
  const { server, token, expires_at } = value as unknown as Credential;
  if (typeof expires_at !== 'string' || !Number.isFinite(Date.parse(expires_at))) {
    throw new Error('Das Ablaufdatum des Runner-Zugangs ist ungültig.');
  }
  return { server, token, expires_at };
}

export function readPending(path: string): PendingCredential | null {
  const value = readStored(path);
  if (!value) return null;
  const { server, token, device_secret, pairing_expires_at } =
    value as unknown as PendingCredential;
  if (
    typeof device_secret !== 'string' ||
    !/^wbd_[\w-]{43}$/.test(device_secret) ||
    typeof pairing_expires_at !== 'string' ||
    !Number.isFinite(Date.parse(pairing_expires_at))
  )
    throw new Error('Die vorherige Kopplung konnte nicht gelesen werden.');
  return { server, token, device_secret, pairing_expires_at };
}
