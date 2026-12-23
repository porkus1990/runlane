/**
 * Default folders of the runner changed with the rename (HR-2). An existing folder of the old name
 * keeps being used, so that repos, worktrees and settings are never silently replaced by empty new ones.
 */
import { existsSync } from 'node:fs';

/** `current` unless only `legacy` exists. */
export function preferExisting(current: string, legacy: string): string {
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}
