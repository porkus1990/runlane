/**
 * A usage limit holds for one model: until its reset no card of the automation starts with it, then
 * one card tries first and the others follow once it succeeded.
 */
import type { Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { ACTIVE_STATUSES } from './common.ts';
import { isParked } from './state.ts';

/** Used when the provider named no time. */
export const LIMIT_PAUSE_MS = 15 * 60_000;
const LOOKBACK_MS = 7 * 86_400_000;

export function resetOf(ctx: AppContext, run: Run): number {
  const reset = ctx.repos.cardEvents
    .listByCard(run.card_id)
    .findLast((e) => e.type === 'usage_limit' && e.payload.run_id === run.id)?.payload.reset_at;
  return typeof reset === 'string'
    ? Date.parse(reset)
    : Date.parse(run.finished_at ?? run.created_at) + LIMIT_PAUSE_MS;
}

/** Why a run with this model has to wait now: the reset is ahead, or another card tries first. */
export function limitLock(
  ctx: AppContext,
  run: Pick<Run, 'executor' | 'model'>,
  now = Date.now(),
): { until: number; probing: boolean } | null {
  const same = (r: Run) => r.executor === run.executor && r.model === run.model;
  const recent = ctx.repos.runs
    .listStartedSince(new Date(now - LOOKBACK_MS).toISOString())
    .filter(same);
  const limited = recent
    .filter((r) => r.status === 'failed' && r.exit_reason === 'usage_limit')
    .sort((a, b) => (a.finished_at ?? '').localeCompare(b.finished_at ?? ''))
    .at(-1);
  if (!limited) return null;
  const since = limited.finished_at ?? limited.created_at;
  if (recent.some((r) => r.status === 'succeeded' && (r.finished_at ?? '') > since)) return null;
  const until = resetOf(ctx, limited);
  if (until > now) return { until, probing: false };
  const tried = ctx.repos.runs
    .listByStatus(ACTIVE_STATUSES)
    .some((r) => same(r) && !isParked(ctx, r));
  return tried ? { until, probing: true } : null;
}
