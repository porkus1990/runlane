/**
 * Hard cost and size limits of a run (HL-4): the effective per-run limits (card value inside the
 * project and instance caps) and the check against the usage a runner reports.
 */
import type { SystemText, Card, Project, Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import {
  DEFAULT_MAX_COST_USD,
  DEFAULT_MAX_RUNTIME_MIN,
  dayKey,
  maxTokensCap,
  maxTurnsCap,
} from './settings.ts';
import { costBalance } from './costs.ts';

export interface RunLimits {
  max_runtime_min: number;
  /** `null`: no limit. */
  max_cost_usd: number | null;
  max_turns: number | null;
  max_tokens: number | null;
}

/** Why a run was stopped; the reason doubles as the run's `exit_reason`. */
export type LimitReason = 'budget_exceeded' | 'tokens_exceeded' | 'turns_exceeded';
export type LimitScope = 'run' | 'day' | 'project';
export interface LimitHit {
  reason: LimitReason;
  scope: LimitScope;
  /** Text for the run log; no secrets, only numbers. */
  text: SystemText;
}

/** The smallest of the given values; `null` if there is none. */
function smallest(...values: (number | null | undefined)[]): number | null {
  const set = values.filter((value): value is number => typeof value === 'number');
  return set.length > 0 ? Math.min(...set) : null;
}

/** A card may only ask for less than the project and the instance allow, never for more. */
export function runLimits(
  ctx: AppContext,
  card: Card,
  project: Project,
  /** The run, to apply the soft limit of its plan assignment (P4-8). */
  runId?: string,
): RunLimits {
  const executor = runId
    ? ctx.repos.runs.get(runId)?.executor
    : (card.agent_config.executor ?? project.defaults.executor);
  const soft = runId ? ctx.repos.jobs.findByRun(runId)?.payload.soft_max_cost_usd : undefined;
  const config = card.agent_config;
  const caps = project.defaults;
  // HS-5: cards that were configured before the bounds existed are cut at run time, not rewritten.
  const bounds = caps.limits;
  return {
    max_runtime_min: smallest(
      config.max_runtime_min ?? DEFAULT_MAX_RUNTIME_MIN,
      bounds?.max_runtime_min,
    )!,
    max_cost_usd: smallest(
      // The CLIs run on a subscription: their cost is a notional figure and nothing entered means
      // no limit. The SDK is always billed per use.
      config.max_cost_usd ?? (executor === 'agent-sdk' ? DEFAULT_MAX_COST_USD : undefined),
      caps.max_cost_usd,
      bounds?.max_cost_usd,
      typeof soft === 'number' ? soft : undefined,
    ),
    max_turns: smallest(config.max_turns, caps.max_turns, maxTurnsCap(ctx)),
    max_tokens: smallest(config.max_tokens, caps.max_tokens, maxTokensCap(ctx)),
  };
}

/** Cost of the runs of one project that started today (workspace time zone). */
export function spentTodayInProject(ctx: AppContext, projectId: string, now = new Date()): number {
  const zone = ctx.repos.settings.getValue('timezone');
  const today = dayKey(now, zone);
  const since = new Date(now.getTime() - 48 * 3_600_000).toISOString();
  return ctx.repos.runs
    .listStartedSince(since)
    .filter((run) => dayKey(new Date(run.started_at!), zone) === today)
    .filter((run) => ctx.repos.cards.get(run.card_id)?.project_id === projectId)
    .reduce((sum, run) => sum + (run.usage?.cost_usd ?? 0), 0);
}

/**
 * Whether the project has nothing left to spend today. Both project budgets count: the simple
 * `daily_budget_usd` and the balance of `daily_budget_micros` in the project's time zone, with or
 * without the strict mode. A run is not started then; it stays queued.
 */
export function projectBudgetSpent(ctx: AppContext, project: Project, now = new Date()): boolean {
  const { daily_budget_usd, daily_budget_micros } = project.defaults;
  if (
    daily_budget_usd !== undefined &&
    spentTodayInProject(ctx, project.id, now) >= daily_budget_usd
  )
    return true;
  return (
    daily_budget_micros !== undefined && costBalance(ctx.repos, now, project).available_micros === 0
  );
}

const usd = (value: number) => value.toFixed(2);

/**
 * First limit the run's current usage exceeds, or `null`. Called with every usage report of a
 * running run, so the daily and project budgets also stop runs that are already going.
 */
export function exceededLimit(
  ctx: AppContext,
  run: Run,
  card: Card,
  project: Project,
  spentToday: number,
  spentInProject: number,
): LimitHit | null {
  const usage = run.usage ?? {};
  const limits = runLimits(ctx, card, project, run.id);
  const cost = usage.cost_usd ?? 0;
  if (limits.max_cost_usd !== null && cost > limits.max_cost_usd) {
    return {
      reason: 'budget_exceeded',
      scope: 'run',
      text: {
        code: 'log.limit_cost',
        params: { spent: usd(cost), limit: usd(limits.max_cost_usd) },
      },
    };
  }
  const tokens = (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0);
  if (limits.max_tokens !== null && tokens > limits.max_tokens) {
    return {
      reason: 'tokens_exceeded',
      scope: 'run',
      text: { code: 'log.limit_tokens', params: { used: tokens, limit: limits.max_tokens } },
    };
  }
  if (limits.max_turns !== null && (usage.turns ?? 0) > limits.max_turns) {
    return {
      reason: 'turns_exceeded',
      scope: 'run',
      text: { code: 'log.limit_turns', params: { used: usage.turns!, limit: limits.max_turns } },
    };
  }
  const projectBudget = project.defaults.daily_budget_usd;
  if (projectBudget !== undefined && spentInProject > projectBudget) {
    return {
      reason: 'budget_exceeded',
      scope: 'project',
      text: {
        code: 'log.limit_project',
        params: { spent: usd(spentInProject), limit: usd(projectBudget) },
      },
    };
  }
  const dayBudget = ctx.repos.settings.getValue('daily_budget_usd');
  if (dayBudget !== null && spentToday > dayBudget) {
    return {
      reason: 'budget_exceeded',
      scope: 'day',
      text: { code: 'log.limit_day', params: { spent: usd(spentToday), limit: usd(dayBudget) } },
    };
  }
  return null;
}
