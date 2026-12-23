/**
 * Project upper bounds for what developers may configure per card (HS-5). Lead and owner are not
 * bound; everyone else may only change a field when the new value stays inside the project's
 * `defaults.limits`. A value that is already outside (the bounds were lowered later) is not
 * "healed" by force: only fields that actually change (numbers: that rise) are checked, and runs clamp the numbers
 * (`runs/limits.ts`).
 */
import type { AgentConfig, Project, ProjectLimits, Schedule } from '@runlane/shared';
import type { FastifyRequest } from 'fastify';
import { permissions } from '../auth/access.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';

/** The part of a card that the bounds apply to. */
export interface ExecutionSettings {
  agent_config?: AgentConfig;
  schedule?: Schedule | null;
}

export type LimitField =
  | 'max_cost_usd'
  | 'max_runtime_min'
  | 'executor'
  | 'model'
  | 'tools'
  | 'runner_selector'
  | 'schedule';

export interface LimitViolation {
  field: LimitField;
  /** The bound that was exceeded, for the message; `null` when it is a switch. */
  limit: number | string[] | null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Entries of `next` that `before` did not already contain and that `allowed` does not list. */
const added = (next: string[] | undefined, before: string[] | undefined, allowed: string[]) =>
  (next ?? []).some((entry) => !allowed.includes(entry) && !(before ?? []).includes(entry));

/** First field of `next` that changes against `before` and leaves the bounds, or `null`. */
export function findViolation(
  limits: ProjectLimits | undefined,
  before: ExecutionSettings,
  next: ExecutionSettings,
): LimitViolation | null {
  if (!limits) return null;
  const was = before.agent_config ?? {};
  const now = next.agent_config ?? {};
  if (
    limits.max_cost_usd !== undefined &&
    now.max_cost_usd !== undefined &&
    now.max_cost_usd > (was.max_cost_usd ?? 0) &&
    now.max_cost_usd > limits.max_cost_usd
  ) {
    return { field: 'max_cost_usd', limit: limits.max_cost_usd };
  }
  if (
    limits.max_runtime_min !== undefined &&
    now.max_runtime_min !== undefined &&
    now.max_runtime_min > (was.max_runtime_min ?? 0) &&
    now.max_runtime_min > limits.max_runtime_min
  ) {
    return { field: 'max_runtime_min', limit: limits.max_runtime_min };
  }
  for (const [field, allowed] of [
    ['executor', limits.allowed_executors],
    ['model', limits.allowed_models],
  ] as const) {
    const value = now[field];
    if (allowed && value !== undefined && value !== was[field] && !allowed.includes(value)) {
      return { field, limit: allowed };
    }
  }
  if (limits.allowed_tools && added(now.tools, was.tools, limits.allowed_tools)) {
    return { field: 'tools', limit: limits.allowed_tools };
  }
  if (limits.allowed_runner_labels && !same(now.runner_selector, was.runner_selector)) {
    // A fixed runner id would bypass the label list, so it is only for lead and owner.
    const selector = now.runner_selector;
    if (
      (selector?.runner_id !== undefined &&
        selector.runner_id !== was.runner_selector?.runner_id) ||
      added(selector?.labels, was.runner_selector?.labels, limits.allowed_runner_labels)
    ) {
      return { field: 'runner_selector', limit: limits.allowed_runner_labels };
    }
  }
  if (limits.allow_schedule === false && next.schedule && !same(next.schedule, before.schedule)) {
    return { field: 'schedule', limit: null };
  }
  return null;
}

const FIELD_NAMES: Record<LimitField, string> = {
  max_cost_usd: 'Kostenlimit',
  max_runtime_min: 'Laufzeitlimit',
  executor: 'Ausführer',
  model: 'Modell',
  tools: 'Werkzeuge',
  runner_selector: 'Runner-Auswahl',
  schedule: 'Zeitplan',
};

/**
 * Rejects a change of the execution settings that leaves the project bounds, unless the caller
 * leads the project or owns the instance. Applies to sessions and to project-bound tokens alike.
 */
export function assertWithinLimits(
  ctx: AppContext,
  request: FastifyRequest,
  project: Project,
  before: ExecutionSettings,
  next: ExecutionSettings,
): void {
  if (permissions(ctx, request.auth, project.id).permissions.manage) return;
  const violation = findViolation(project.defaults.limits, before, next);
  if (!violation) return;
  const { field, limit } = violation;
  const bound = Array.isArray(limit)
    ? ` Erlaubt: ${limit.join(', ') || 'nichts'}.`
    : limit === null
      ? ' Zeitpläne sind in diesem Projekt der Leitung vorbehalten.'
      : ` Obergrenze des Projekts: ${limit}.`;
  throw new AppError(
    403,
    'board.limit_exceeded',
    `${FIELD_NAMES[field]} liegt außerhalb der Projekt-Obergrenzen.${bound}`,
    { field, limit },
  );
}
