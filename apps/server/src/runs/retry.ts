/**
 * Automatic retries with backoff (HL-7). A run that fails for a transient reason is queued again
 * up to `RUNLANE_RETRY_MAX_ATTEMPTS` times; every retry waits longer (exponential, with jitter)
 * and carries its earliest start in `runs.not_before`. Failures of the task itself and every
 * limit or decision of a person are final.
 */
import type { Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';

/** Longest wait between two attempts. */
export const MAX_BACKOFF_MS = 15 * 60_000;
/** Jitter: the wait varies by this share up and down, so retries of many runs do not align. */
const JITTER = 0.25;

/** `exit_reason`s that are transient by name. */
const TRANSIENT_REASONS = new Set(['runner_lost', 'rate_limited', 'network_error']);
/** Text of an executor's error that points at the network or a throttling provider. */
const TRANSIENT_TEXT =
  /\b(?:429|502|503|504|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE)\b|rate[ _-]?limit|overloaded|network|socket hang up|temporarily unavailable/i;
/** Reasons that must never be repeated, whatever their text says. */
const FINAL_REASONS = new Set([
  'budget_exceeded',
  'tokens_exceeded',
  'turns_exceeded',
  'parked_expired',
  'timed_out',
  'cancelled',
  'interrupted',
  'rejected',
  'repo_path_missing',
]);

/** Whether a failed run's `exit_reason` is worth another attempt. */
export function isTransientFailure(reason: string | null | undefined): boolean {
  if (!reason || FINAL_REASONS.has(reason)) return false;
  if (TRANSIENT_REASONS.has(reason)) return true;
  // `publish_failed` is only transient when the error text shows a network problem.
  return TRANSIENT_TEXT.test(reason);
}

/**
 * Wait before retry number `retry` (1 = first): `base * 2^(retry-1)` with +-25 % jitter, at most
 * 15 minutes. `random` returns [0, 1).
 */
export function backoffMs(retry: number, baseSeconds: number, random: () => number): number {
  const exact = baseSeconds * 1000 * 2 ** Math.max(0, retry - 1);
  const jittered = exact * (1 - JITTER + 2 * JITTER * random());
  return Math.min(MAX_BACKOFF_MS, Math.round(jittered));
}

/**
 * Number of automatic retries in front of this run: runs that were queued by the retry logic
 * carry `not_before`; manual retries and continuations do not and end the count.
 */
export function retriesBefore(ctx: AppContext, run: Run): number {
  let count = 0;
  for (let cur: Run | undefined = run; cur?.not_before && cur.parent_run_id; count++) {
    cur = ctx.repos.runs.get(cur.parent_run_id);
  }
  return count;
}

/** Retries of a failure before anything ran (P4-3); the configured maximum may lower it. */
export const PREPARE_RETRIES = 3;
/** `exit_reason`s of a runner that cannot do the run at all; repeating would not help. */
export const CONFIG_REASONS: ReadonlySet<string> = new Set([
  'missing_tools',
  'agent_login_missing',
  'runner_configuration',
  'repo_path_missing',
]);

/** The wait before repeating a run that provably changed nothing, or `null` after three tries. */
export function prepareRetryDelay(
  ctx: AppContext,
  failed: Run,
  random: () => number,
): number | null {
  const retry = retriesBefore(ctx, failed) + 1;
  if (retry > Math.min(PREPARE_RETRIES, ctx.config.retryMaxAttempts)) return null;
  return backoffMs(retry, ctx.config.retryBaseSeconds, random);
}

/** The wait before the next automatic retry of `failed`, or `null` if it must not be retried. */
export function nextRetryDelay(ctx: AppContext, failed: Run, random: () => number): number | null {
  if (!isTransientFailure(failed.exit_reason)) return null;
  const retry = retriesBefore(ctx, failed) + 1;
  if (retry > ctx.config.retryMaxAttempts) return null;
  return backoffMs(retry, ctx.config.retryBaseSeconds, random);
}
