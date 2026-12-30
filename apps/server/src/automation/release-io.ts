/** The host operator provisions private directories outside Runlane's data and the runner
 * sandbox. No paths, programs, arguments or network destinations originate in cards. */
import { randomUUID } from 'node:crypto';
import { constants, lstatSync, linkSync, type Stats } from 'node:fs';
import { open, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';

const owned = (s: Stats) =>
  process.getuid !== undefined && (s.uid === 0 || s.uid === process.getuid());
export const trusted = (s: Stats) => owned(s) && (s.mode & 0o077) === 0;

export function privateDir(dir: string, dataDir: string) {
  if (!isAbsolute(dir) || !constants.O_NOFOLLOW || !relative(dataDir, dir).startsWith('../'))
    return false;
  const root = lstatSync(dir);
  if (!root.isDirectory() || !trusted(root)) return false;
  for (let parent = dirname(dir); ; parent = dirname(parent)) {
    const info = lstatSync(parent);
    if (!info.isDirectory() || !owned(info)) return false;
    // Root-owned sticky /tmp is the only acceptable shared ancestor.
    if (info.mode & 0o022 && !(info.uid === 0 && info.mode & 0o1000)) return false;
    if (dirname(parent) === parent) return true;
  }
}

export async function readPrivate(dir: string, name: string): Promise<unknown> {
  const file = await open(
    join(dir, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || !trusted(info) || info.nlink !== 1 || info.size < 1 || info.size > 16_384)
      throw new Error('Untrusted release record');
    const blob = Buffer.alloc(info.size);
    if ((await file.read(blob)).bytesRead !== info.size)
      throw new Error('Incomplete release record');
    const after = await stat(join(dir, name));
    if (after.ino !== info.ino || after.dev !== info.dev || after.ctimeMs !== info.ctimeMs)
      throw new Error('Changed release record');
    return JSON.parse(blob.toString('utf8'));
  } catch {
    throw new Error('Invalid release record');
  } finally {
    await file.close();
  }
}

/** A fully written request appears once by hard-linking it into place, never replacing an
 * existing request. The durable reservation and the last policy check precede publication. */
export async function publishOnce(
  dir: string,
  name: string,
  content: object,
  reserve: () => boolean,
) {
  const temp = join(dir, '.' + randomUUID() + '.tmp');
  await writeFile(temp, JSON.stringify(content), { flag: 'wx', mode: 0o600, flush: true });
  try {
    if (!reserve()) return false;
    linkSync(temp, join(dir, name));
    return true;
  } finally {
    await unlink(temp);
    // On power loss the journal entry must survive as well as the file bytes.
    const directory = await open(
      dir,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY,
    );
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
}
/** Absence is distinct from malformed, unreadable or ambiguous state. */
export async function readOptional(dir: string, name: string) {
  return readPrivate(dir, name).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
    return undefined;
  });
}
