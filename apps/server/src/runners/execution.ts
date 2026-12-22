import { executionProfileOf, type Project, type Run, type Runner } from '@werkbank/shared';
import type { AppContext } from '../context.ts';
import { runHandoffsCurrent } from '../planning/handoffs.ts';

/** Re-read operator-issued credentials even when the runner connection is already open. */
export function runnerAuthorized(
  ctx: AppContext,
  runner: Runner,
  project: Project,
  scoped: boolean,
): boolean {
  if (runner.kind !== 'remote') return !scoped || runner.kind === 'embedded';
  const token = runner.token_id ? ctx.repos.apiTokens.get(runner.token_id) : undefined;
  return Boolean(
    token?.scopes.includes('runner') &&
    (!ctx.config.team || (token.project_id && token.expires_at)) &&
    (!token.expires_at || Date.parse(token.expires_at) > Date.now()) &&
    (token.project_id === project.id || (!scoped && !token.project_id)),
  );
}

export function supportsNoShell(runner: Runner, executor: string): boolean {
  return (
    runner.capabilities.execution?.revision === 1 &&
    runner.capabilities.execution.no_shell.includes(executor)
  );
}

export function executionCurrent(ctx: AppContext, run: Run): boolean {
  const job = ctx.repos.jobs.findByRun(run.id);
  const card = ctx.repos.cards.get(run.card_id);
  const project = card && ctx.repos.projects.get(card.project_id);
  const runner = run.runner_id && ctx.repos.runners.get(run.runner_id);
  if (
    !job ||
    !card ||
    card.archived ||
    !project ||
    project.archived ||
    !runHandoffsCurrent(ctx, run.id)
  )
    return false;
  const profile = executionProfileOf(project.defaults);
  if (
    !profile ||
    profile === 'isolated' ||
    profile !== (job.payload.execution_profile ?? 'trusted')
  ) {
    return false;
  }
  const noShell = job.payload.execution_shell_locked === true || profile === 'no_shell';
  // Synthetic jobs also use run tokens, without a runner row.
  if (!runner) return !run.runner_id && !noShell;
  return (
    runnerAuthorized(ctx, runner, project, noShell) &&
    (!noShell || supportsNoShell(runner, run.executor))
  );
}
