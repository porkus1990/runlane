/** Limits and switches of the run service (PLAN 6.9). */
import { USD_MICROS } from '@runlane/shared';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { costBalance } from './costs.ts';
export { dayKey, DEFAULT_MAX_COST_USD } from './costs.ts';

export const DEFAULT_MAX_RUNTIME_MIN = 60;
export const DEFAULT_MAX_RUNS_PER_CARD_PER_DAY = 3;
/** Own setting key; not part of the well-known keys in `packages/shared`. */
export const RUNS_PER_CARD_KEY = 'max_runs_per_card_per_day';
export const BUDGET_WARNING_SHARE = 0.8;
/** Instance caps for the turns and tokens of one run (HL-4); missing means no cap. */
export const MAX_TURNS_KEY = 'max_turns_per_run';
export const MAX_TOKENS_KEY = 'max_tokens_per_run';

export const automationPatchSchema = z
  .strictObject({
    paused: z.boolean(),
    daily_budget_usd: z.number().nonnegative().nullable(),
    max_parallel: z.number().int().positive(),
    max_runs_per_card_per_day: z.number().int().positive(),
    max_turns_per_run: z.number().int().positive().nullable(),
    max_tokens_per_run: z.number().int().positive().nullable(),
  })
  .partial();
export type AutomationPatch = z.infer<typeof automationPatchSchema>;

export function maxRunsPerCard(ctx: AppContext): number {
  const stored = ctx.repos.settings.list().find((s) => s.key === RUNS_PER_CARD_KEY)?.value;
  const parsed = z.number().int().positive().safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_MAX_RUNS_PER_CARD_PER_DAY;
}

function cap(ctx: AppContext, key: string): number | null {
  const stored = ctx.repos.settings.list().find((s) => s.key === key)?.value;
  const parsed = z.number().int().positive().safeParse(stored);
  return parsed.success ? parsed.data : null;
}
export const maxTurnsCap = (ctx: AppContext) => cap(ctx, MAX_TURNS_KEY);
export const maxTokensCap = (ctx: AppContext) => cap(ctx, MAX_TOKENS_KEY);

export function spentToday(ctx: AppContext, now = new Date()): number {
  return costBalance(ctx.repos, now).charged_micros / USD_MICROS;
}

export function automationState(ctx: AppContext) {
  const { settings } = ctx.repos;
  const daily_budget_usd = settings.getValue('daily_budget_usd');
  const { charged_micros, held_micros, available_micros, unknown_cost_runs } = costBalance(
    ctx.repos,
    new Date(),
  );
  const spent_today_usd = charged_micros / USD_MICROS;
  return {
    paused: settings.getValue('automation_paused'),
    daily_budget_usd,
    spent_today_usd,
    reserved_today_usd: held_micros / USD_MICROS,
    available_today_usd: available_micros === null ? null : available_micros / USD_MICROS,
    unknown_cost_runs,
    budget_warning:
      daily_budget_usd !== null && spent_today_usd >= daily_budget_usd * BUDGET_WARNING_SHARE,
    budget_exhausted: available_micros === 0,
    max_parallel: settings.getValue('max_parallel'),
    max_runs_per_card_per_day: maxRunsPerCard(ctx),
    max_turns_per_run: maxTurnsCap(ctx),
    max_tokens_per_run: maxTokensCap(ctx),
  };
}
