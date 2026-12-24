/** The daily run limit of a card: what counts, for the limit itself and for what a person sees. */
import type { Run } from '@runlane/shared';
import { CONTINUED } from '../approvals/store.ts';
import type { AppContext } from '../context.ts';
import { INTERRUPTED_BY_SHUTDOWN } from './common.ts';
import { dayKey } from './settings.ts';

/** Runs of today that count against the limit, out of all runs of one card. */
export function countedToday(ctx: AppContext, cardId: string, runs: readonly Run[]): number {
  const zone = ctx.repos.settings.getValue('timezone');
  const today = dayKey(new Date(), zone);
  const automatic = new Set(
    ctx.repos.cardEvents
      .listByCard(cardId)
      .flatMap((e) => (e.type === 'run_queued' && e.payload.uncounted ? [e.payload.run_id] : [])),
  );
  return runs.filter(
    (r) =>
      dayKey(new Date(r.created_at), zone) === today &&
      !automatic.has(r.id) &&
      !(
        r.parent_run_id &&
        [...CONTINUED, INTERRUPTED_BY_SHUTDOWN].includes(
          ctx.repos.runs.get(r.parent_run_id)?.exit_reason ?? '',
        )
      ),
  ).length;
}
