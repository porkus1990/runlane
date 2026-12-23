/**
 * Lost connections (P4-2). A silent runner does not end its runs at once: they are only marked
 * ("Verbindung verloren"), stay the same run and keep the card locked. After the grace period
 * (`RUNLANE_RUNNER_GRACE_MIN`) the run is given up; a success the same runner delivers later is
 * still taken over as long as nothing followed it.
 */
import type { Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { unresolved } from './external.ts';

/** Card events of the connection state; the last one of a run counts. */
export const CONNECTION_LOST = 'connection_lost';
export const CONNECTION_RESTORED = 'connection_restored';
/** Card event written when a run is finally given up because its runner is gone. */
export const RUN_LOST = 'run_lost';
export const RUN_RECOVERED = 'run_recovered';

export const graceMs = (ctx: AppContext): number => ctx.config.runnerGraceMin * 60_000;

export function isConnectionLost(ctx: AppContext, run: Run): boolean {
  const last = ctx.repos.cardEvents
    .listByCard(run.card_id)
    .findLast(
      (e) =>
        (e.type === CONNECTION_LOST || e.type === CONNECTION_RESTORED) &&
        e.payload.run_id === run.id,
    );
  return last?.type === CONNECTION_LOST;
}

/** Fingerprint of the marker that asks to check what a lost run did outside this server. */
export const lossFingerprint = (runId: string) => 'runner-loss/' + runId;

/**
 * Whether a success reported after the run was given up may still count: the run was given up only
 * because of the connection, nothing was queued after it and no other external action is open.
 * Returns the markers of the loss to confirm, or `null`.
 */
export function lateSuccessMarkers(ctx: AppContext, run: Run): string[] | null {
  if (run.status !== 'failed') return null;
  const events = ctx.repos.cardEvents.listByCard(run.card_id);
  if (!events.some((e) => e.type === RUN_LOST && e.payload.run_id === run.id)) return null;
  if (ctx.repos.runs.listByCard(run.card_id).some((other) => other.attempt > run.attempt))
    return null;
  const open = unresolved(events);
  const own = open.filter((e) => e.payload.fingerprint === lossFingerprint(run.id));
  return open.length === own.length ? own.map((e) => e.id) : null;
}
