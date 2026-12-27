/** Which sources and links are still looked after on their own. */

/** Failures a person has to fix; trying again cannot help. */
const NEEDS_A_PERSON = new Set(['unauthorized', 'invalid_config']);

/** Longest and shortest pause before a failing source or link is tried again on its own. */
const MAX_ERROR_WAIT_MS = 60 * 60_000;
const MIN_ERROR_WAIT_MS = 5 * 60_000;

export const retriesByItself = (kind: string | null): boolean => !NEEDS_A_PERSON.has(kind ?? '');

/** Not paused, and in state `error` only for reasons that may pass. */
export function lookedAfter(row: { status: string; last_error_code: string | null }): boolean {
  if (row.status === 'paused') return false;
  return row.status !== 'error' || retriesByItself(row.last_error_code);
}

/** Pause before the next try of a source or link in state `error`, by its failed runs in a row. */
export function errorWaitMs(failedRuns: number): number {
  return Math.min(MAX_ERROR_WAIT_MS, MIN_ERROR_WAIT_MS * 2 ** Math.max(0, failedRuns - 1));
}
