/**
 * Fencing of runner reports (HL-2). A run carries an epoch that rises with every assignment and
 * when the server gives the run up (`runner_lost`). A report whose epoch is not the current one
 * comes from a runner that no longer owns the run and must change nothing.
 */

/** Largest epoch a report without an epoch (older runner) is still accepted for. */
const LEGACY_MAX_EPOCH = 1;

/**
 * `current` is the epoch stored with the run, `reported` the one the runner sent back (`undefined`
 * from runners that predate fencing). Without an epoch only a run that was never handed out again
 * or given up counts as current.
 */
export function isStaleEpoch(current: number | undefined, reported: number | undefined): boolean {
  const now = current ?? 0;
  if (reported === undefined) return now > LEGACY_MAX_EPOCH;
  return reported !== now;
}
