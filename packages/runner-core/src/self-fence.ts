import { RUNNER_SELF_FENCE_AFTER_MS } from './protocol.ts';

/** Shortest window accepted, so a typo cannot make the runner give up a run on every blip. */
export const MIN_SELF_FENCE_SECONDS = 10;

/**
 * `RUNLANE_RUNNER_SELF_FENCE_SECONDS`: how long the runner may be without the server before it
 * ends its agents itself (HL-2). Anything unreadable or too small means the default: the grace the
 * server announces plus 30 s, without one the lease window plus 30 s.
 */
export function selfFenceMs(
  value: string | undefined,
  fallback: number = RUNNER_SELF_FENCE_AFTER_MS,
): number {
  const seconds = value?.trim() ? Number(value) : NaN;
  return Number.isFinite(seconds) && seconds >= MIN_SELF_FENCE_SECONDS
    ? Math.round(seconds * 1000)
    : fallback;
}
