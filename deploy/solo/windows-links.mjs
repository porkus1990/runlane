import { lstatSync, readFileSync, readlinkSync, symlinkSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Restore the package's internal pnpm layout without native archive links or admin rights. */
export function prepareWindowsLinks(root) {
  if (process.platform !== 'win32') return;
  const file = join(root, 'deploy', 'solo', 'windows-links.json');
  let links;
  try {
    links = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    // Older Windows archives already have real archive links.
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const [source, target] of links) {
    if (
      ![source, target].every(
        (path) =>
          /^[\w@.+/-]+$/.test(path) &&
          path.split('/').every((part) => part && part !== '.' && part !== '..'),
      )
    )
      throw new Error('Invalid internal package link');
    const from = join(root, source);
    const to = resolve(root, target);
    const existing = lstatSync(from, { throwIfNoEntry: false });
    if (existing) {
      if (!existing.isSymbolicLink()) throw new Error(`Package link conflicts with ${source}`);
      if (resolve(readlinkSync(from)).toLowerCase() === to.toLowerCase()) continue;
      unlinkSync(from);
    }
    // Junctions store absolute paths. Rebuild them when an extracted package has moved.
    symlinkSync(to, from, 'junction');
  }
}
