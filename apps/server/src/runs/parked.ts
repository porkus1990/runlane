/**
 * Expiry of parked runs (HL-5): a run that waits for an answer or a decision without a running
 * agent ends as `cancelled` with `parked_expired` after `RUNLANE_PARKED_DAYS`. The time a run
 * has been parked comes from the database (`updated_at` of the run), so a restart keeps it.
 */
import type { Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';

/** `exit_reason` of a run whose wait for an answer or decision ran out. */
export const PARKED_EXPIRED = 'parked_expired';
/** Message of the one-time warning event of a run; it marks that the warning was given. */
export const PARKED_WARNING_MESSAGE = 'Dieser wartende Lauf läuft in etwa einem Tag ab.';
/** The warning comes this long before the expiry. */
export const PARKED_WARNING_LEAD_MS = 24 * 3_600_000;
const DAY_MS = 24 * 3_600_000;

/** Configured wait in milliseconds; `0` if parked runs never expire. */
export const parkedLimitMs = (ctx: AppContext): number => ctx.config.parkedDays * DAY_MS;

/** When the run expires (epoch ms), `null` if parked runs never expire. */
export function parkedDeadline(ctx: AppContext, run: Run): number | null {
  const limit = parkedLimitMs(ctx);
  return limit > 0 ? Date.parse(run.updated_at) + limit : null;
}

export interface ParkedNotice {
  type: 'warning' | 'expired';
  run: Run;
  card_ref: string;
  card_title: string;
  /** Path of the run in the web app, for links in notifications. */
  path: string;
}
type Listener = (notice: ParkedNotice) => void;
const listeners = new WeakMap<AppContext, Set<Listener>>();

/** For notifications: called for the one-time warning and for every expiry. */
export function onParked(ctx: AppContext, listener: Listener): () => void {
  let set = listeners.get(ctx);
  if (!set) listeners.set(ctx, (set = new Set()));
  set.add(listener);
  return () => void set.delete(listener);
}

export function announceParked(ctx: AppContext, notice: ParkedNotice): void {
  for (const listener of listeners.get(ctx) ?? []) {
    try {
      listener(notice);
    } catch {
      // A broken notification channel must not hold up the sweep.
    }
  }
}
