/** Which runner may take which run, and why a queued card still waits. */
import { isManaged } from '../automation/store.ts';
import type { AppContext } from '../context.ts';
import { cardRef } from '../board/common.ts';
import { openRunOf, isParked } from './state.ts';
import { fallbackExecutor } from './content.ts';
import { RESTRICTABLE, ACTIVE_STATUSES } from './common.ts';
import {
  executionProfileOf,
  type Card,
  type Project,
  type Run,
  type Runner,
} from '@runlane/shared';
import type { WorkCard } from '@runlane/shared/workspace';
import { needsOwnerCheck } from './external.ts';
import { runnerHub } from '../runners/hub.ts';
import { runnerAuthorized, supportsNoShell } from '../runners/execution.ts';
import { costPreview } from './costs.ts';
import { chooseModel, type ModelChoice } from './model-auto.ts';
import { automationState } from './settings.ts';
import { isWorkerToken, WORKER_LABEL, workerRunId } from '../runners/worker-token.ts';
import { projectBudgetSpent } from './limits.ts';

export function runnerMatches(
  ctx: AppContext,
  runner: Runner,
  run: Pick<Run, 'executor'> & { id?: string },
  card: Card,
  project: Project,
): boolean {
  const profile = executionProfileOf(project.defaults);
  if (!profile || profile === 'isolated') return false;
  const noShell = profile === 'no_shell';
  if ((run.executor === 'claude-code' || run.executor === 'codex-cli') && isManaged(ctx, card.id)) {
    const info = runner.capabilities;
    const token = runner.token_id && ctx.repos.apiTokens.get(runner.token_id);
    if (
      runner.status === 'offline' ||
      info.agent_auth?.[run.executor] !== 'ready' ||
      info.storage?.free_bytes == null ||
      info.storage.free_bytes < info.storage.min_bytes ||
      (card.kind === 'code' && !info.tools.includes('git')) ||
      (runner.kind === 'remote' && (!token || !token.expires_at || token.project_id !== project.id))
    )
      return false;
  }
  if (!runnerAuthorized(ctx, runner, project, noShell)) return false;
  if (runner.kind === 'remote' && runner.token_id) {
    const token = ctx.repos.apiTokens.get(runner.token_id);
    if (token && isWorkerToken(token)) {
      // A one-time worker only gets work of its project, and the one run it was issued for (HW-1).
      const bound = workerRunId(token);
      if (!token.project_id || (bound && bound !== run.id)) return false;
    } else if (runner.capabilities.labels.includes(WORKER_LABEL)) {
      return false;
    }
  }
  if (noShell && (!RESTRICTABLE.includes(run.executor) || !supportsNoShell(runner, run.executor))) {
    return false;
  }
  if (!runner.capabilities.executors.includes(run.executor)) return false;
  // Runner selection is about machines; the cloud is chosen by its executor (D-253).
  const selector = card.agent_config.runner_selector;
  if (runner.kind === 'cloud' && !selector?.runner_id) return true;
  // `agent-sdk` only exists in the server, whatever runner is the default.
  const wanted =
    selector?.runner_id ??
    (run.executor === 'agent-sdk'
      ? undefined
      : (project.defaults.runner ?? ctx.repos.settings.getValue('default_runner')));
  // A selector with labels overrides the project's and workspace's default runner.
  if (wanted && (selector?.runner_id || !selector?.labels?.length)) {
    if (wanted !== runner.id && wanted !== runner.name) return false;
  }
  return !selector?.labels?.some((label) => !runner.capabilities.labels.includes(label));
}

export function chooseRunModel(
  ctx: AppContext,
  card: Card,
  project: Project,
  executor: string,
  model: string | null,
  prompt: string,
  units?: Parameters<typeof costPreview>[5],
): ModelChoice {
  const runners = ctx.repos.runners.list();
  const hosts = runners.filter((runner) => runnerMatches(ctx, runner, { executor }, card, project));
  const selector = card.agent_config.runner_selector;
  const selected =
    selector?.runner_id ||
    selector?.labels?.length ||
    (executor !== 'agent-sdk' &&
      (project.defaults.runner || ctx.repos.settings.getValue('default_runner')));
  const profile = executionProfileOf(project.defaults);
  const allowUnconnected =
    !selected &&
    (profile === 'trusted' || profile === 'no_shell') &&
    // A runner paired to a different project cannot provide or suppress this project's default.
    !runners.some(
      (runner) =>
        runner.capabilities.executors.includes(executor) &&
        runnerAuthorized(ctx, runner, project, profile === 'no_shell'),
    );
  return chooseModel(
    ctx,
    card,
    project,
    executor,
    model || null,
    hosts,
    allowUnconnected,
    Buffer.byteLength(prompt),
    units,
  );
}

/** Snapshot dispatch constraints once per workspace request. Return no project names,
 * cost figures or runner identifiers to members of the project. */
export function queueReasons(ctx: AppContext, projects: ReadonlyMap<string, Project>) {
  const { repos } = ctx;
  const queued = repos.runs.listByStatus(['queued']);
  const reasons = new Map<string, Pick<WorkCard, 'queueReason' | 'queueBlocker'>>();
  if (!queued.length) return reasons;
  const state = automationState(ctx);
  const active = repos.runs.listByStatus(ACTIVE_STATUSES).filter((r) => !isParked(ctx, r));
  const perProject = new Map<string, Card[]>();
  for (const run of active) {
    const card = repos.cards.get(run.card_id);
    if (!card) continue;
    const running = perProject.get(card.project_id);
    if (running) running.push(card);
    else perProject.set(card.project_id, [card]);
  }
  const runners = repos.runners.list().filter((r) => r.status !== 'offline');
  for (const run of queued) {
    const card = repos.cards.get(run.card_id);
    const project = card && projects.get(card.project_id);
    if (!card || card.archived || !project) continue;
    const set = (queueReason: NonNullable<WorkCard['queueReason']>) =>
      reasons.set(card.id, { queueReason });
    if (needsOwnerCheck(ctx, card.id)) set('external_check');
    else if (state.paused) set('paused');
    else if (state.budget_exhausted) set('budget');
    else {
      const hosts = runners.filter((r) => runnerMatches(ctx, r, run, card, project));
      const running = perProject.get(project.id) ?? [];
      const limit = project.defaults.max_parallel_runs ?? 1;
      if (!hosts.length) set('offline');
      else if (projectBudgetSpent(ctx, project)) set('project_budget');
      // The same order as the claim, so that the reason names the limit that really holds.
      else if (active.length >= state.max_parallel) set('global_limit');
      else if (repos.runs.listByCard(card.id).some((r) => runnerHub(ctx).hasAssignedRun(r.id)))
        set('busy');
      else if (running.length >= limit)
        reasons.set(card.id, {
          queueReason: 'project_limit',
          // Only ever a card of the same project: the caller may see it.
          queueBlocker: { ref: cardRef(project, running[0]!), limit },
        });
      else if (!hosts.some((r) => r.status === 'online')) set('runner_busy');
    }
  }
  return reasons;
}

/** Dry check for a manual code run. Queueing remains possible while runners are offline. */
export function codeCapacity(ctx: AppContext, card: Card) {
  const project = ctx.repos.projects.get(card.project_id)!;
  const executor =
    openRunOf(ctx, card.id)?.executor ??
    card.agent_config.executor ??
    project.defaults.executor ??
    fallbackExecutor(ctx, null, card);
  const matching = ctx.repos.runners
    .list()
    .filter((r) => runnerMatches(ctx, r, { executor }, card, project));
  const status = matching.some((r) => r.status === 'online')
    ? 'online'
    : matching.some((r) => r.status === 'busy')
      ? 'busy'
      : 'offline';
  // Evaluate the candidate with the same project token, labels and executor restrictions
  // as dispatch. An explicit assignment replaces just the runner id.
  const eligible = ctx.repos.runners
    .list()
    .filter((r) =>
      runnerMatches(
        ctx,
        r,
        { executor },
        {
          ...card,
          agent_config: {
            ...card.agent_config,
            runner_selector: { ...card.agent_config.runner_selector, runner_id: r.id },
          },
        },
        project,
      ),
    )
    .map((r) => r.id);
  const profile = executionProfileOf(project.defaults);
  const reason = !profile
    ? 'unknown_profile'
    : profile === 'isolated'
      ? 'vm_unavailable'
      : profile === 'no_shell' && status === 'offline'
        ? 'no_shell_runner'
        : null;
  return { executor, status, eligible, profile, reason };
}
