/** Limits and switches of the run service (PLAN 6.9). */
import { z } from 'zod';
import type { AppContext } from '../context.ts';

export const DEFAULT_MAX_RUNTIME_MIN = 60;
export const DEFAULT_MAX_COST_USD = 5;
export const DEFAULT_MAX_RUNS_PER_CARD_PER_DAY = 3;
/** Own setting key; not part of the well-known keys in `packages/shared`. */
export const RUNS_PER_CARD_KEY = 'max_runs_per_card_per_day';
export const BUDGET_WARNING_SHARE = 0.8;

export const automationPatchSchema = z
  .object({
    paused: z.boolean(),
    daily_budget_usd: z.number().nonnegative().nullable(),
    max_parallel: z.number().int().positive(),
    max_runs_per_card_per_day: z.number().int().positive(),
  })
  .partial();
export type AutomationPatch = z.infer<typeof automationPatchSchema>;

export function maxRunsPerCard(ctx: AppContext): number {
  const stored = ctx.repos.settings.list().find((s) => s.key === RUNS_PER_CARD_KEY)?.value;
  const parsed = z.number().int().positive().safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_MAX_RUNS_PER_CARD_PER_DAY;
}

/** Calendar day of a timestamp in the workspace's time zone, e.g. `2026-12-12`. */
export function dayKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);
}

function costsToday(ctx: AppContext, now = new Date()) {
  const zone = ctx.repos.settings.getValue('timezone');
  const today = dayKey(now, zone);
  // No time zone is more than a day away from UTC; the exact day is checked below.
  const since = new Date(now.getTime() - 48 * 3_600_000).toISOString();
  const runs = ctx.repos.runs
    .listStartedSince(since)
    .filter((run) => dayKey(new Date(run.started_at!), zone) === today);
  return {
    unknown_cost_runs: runs.filter((run) => run.usage?.cost_usd == null).length,
    spent_today_usd: runs.reduce((sum, run) => sum + (run.usage?.cost_usd ?? 0), 0),
  };
}
export function spentToday(ctx: AppContext, now = new Date()): number {
  return costsToday(ctx, now).spent_today_usd;
}

export function automationState(ctx: AppContext) {
  const { settings } = ctx.repos;
  const daily_budget_usd = settings.getValue('daily_budget_usd');
  const { spent_today_usd, unknown_cost_runs } = costsToday(ctx);
  return {
    paused: settings.getValue('automation_paused'),
    daily_budget_usd,
    spent_today_usd,
    unknown_cost_runs,
    budget_warning:
      daily_budget_usd !== null && spent_today_usd >= daily_budget_usd * BUDGET_WARNING_SHARE,
    budget_exhausted: daily_budget_usd !== null && spent_today_usd >= daily_budget_usd,
    max_parallel: settings.getValue('max_parallel'),
    max_runs_per_card_per_day: maxRunsPerCard(ctx),
  };
}
