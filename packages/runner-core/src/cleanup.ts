/**
 * Clean-up of the runner's data folder: empty folders under `runs/` and the default age after
 * which worktrees are removed (PLAN 6.5 step 8).
 */
import { rmdirSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const DEFAULT_WORKTREE_DAYS = 14;
export const CLEANUP_INTERVAL_MS = 6 * 60 * 60_000;

/** `WERKBANK_WORKTREE_DAYS`; 0 keeps worktrees forever, anything unreadable means the default. */
export function worktreeDays(value: string | undefined): number {
  const days = value?.trim() ? Number(value) : NaN;
  return Number.isFinite(days) && days >= 0 ? days : DEFAULT_WORKTREE_DAYS;
}

/** Deletes a folder only if it is empty. Synchronous, so no run can start in between. */
export function removeIfEmpty(dir: string): void {
  try {
    rmdirSync(dir);
  } catch {
    // Not empty or already gone.
  }
}

/**
 * Removes what earlier runs left empty under `runs/`: `<run>/work`, `<run>` and `card-<id>`.
 * `busy` names the entries of runs that are active; it is asked right before each removal.
 */
export async function removeEmptyRunDirs(
  dataDir: string,
  busy: (name: string) => boolean,
): Promise<void> {
  const runs = join(dataDir, 'runs');
  for (const entry of await readdir(runs, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || busy(entry.name)) continue;
    removeIfEmpty(join(runs, entry.name, 'work'));
    removeIfEmpty(join(runs, entry.name));
  }
}
