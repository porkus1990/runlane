/**
 * Checksum of a plugin folder (DECISIONS E-06). The digest covers relative paths, file contents and
 * the executable bit, never timestamps or owners, and it does not follow symlinks (the link target
 * text is hashed instead). Same tree, same digest, whatever the order in which the files were made.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';

/** A plugin folder larger than this is refused instead of blocking the server while hashing. */
export const MAX_FILES = 100_000;
export const MAX_BYTES = 1024 ** 3;

export class IntegrityError extends Error {}

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function treeDigest(root: string): string {
  const total = createHash('sha256');
  let files = 0;
  let bytes = 0;

  const walk = (relative: string): void => {
    const dir = relative ? join(root, relative) : root;
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      byCodePoint(a.name, b.name),
    );
    for (const entry of entries) {
      // Version control data does not run; the code that does is what is hashed.
      if (entry.name === '.git') continue;
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      const full = join(root, path);
      if (++files > MAX_FILES) throw new IntegrityError('Der Plugin-Ordner ist zu groß.');
      if (entry.isSymbolicLink()) {
        total.update(`L\0${path}\0${readlinkSync(full)}\n`);
      } else if (entry.isDirectory()) {
        total.update(`D\0${path}\n`);
        walk(path);
      } else if (entry.isFile()) {
        const stat = lstatSync(full);
        bytes += stat.size;
        if (bytes > MAX_BYTES) throw new IntegrityError('Der Plugin-Ordner ist zu groß.');
        const hash = createHash('sha256').update(readFileSync(full)).digest('hex');
        total.update(`F\0${path}\0${stat.mode & 0o111 ? 'x' : '-'}\0${hash}\n`);
      } else {
        // Sockets, devices and the like have no place in a plugin.
        total.update(`O\0${path}\n`);
      }
    }
  };

  walk('');
  return `sha256:${total.digest('hex')}`;
}
