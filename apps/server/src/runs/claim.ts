import { claimAllowed } from '../automation/store.ts';
import { limitLock } from './limit-lock.ts';
import { systemLog } from '@runlane/shared';
import { missingText } from './ready.ts';
import { runAttachments } from '../attachments/service.ts';
import type { AppContext } from '../context.ts';
import { levelOf, isParked } from './state.ts';
import {
  RESTRICTABLE,
  ACTIVE_STATUSES,
  NO_SHELL_KINDS,
  LEASE_MS,
  MCP_PATH,
  PLUGINS_PATH,
  MCP_SERVER_NAME,
  type RunCommands,
} from './common.ts';
import { runRepository, pluginTools, runPlugins, preparePlugins, jobSecrets } from './content.ts';
import { runnerMatches } from './capacity.ts';
import { issueCost } from './run-costs.ts';
import type { RunJournal } from './journal.ts';
import type { RunEnding } from './ending.ts';
import { unresolved } from './external.ts';
import { createRepositories } from '@runlane/db';
import { GATEWAY_SERVER_NAME } from '@runlane/mcp-gateway';
import { assertRunKnowledgeCurrent } from '../planning/context.ts';
import { dispatchPlan } from '../planning/dispatch.ts';
import { withPlanHandoffs } from '@runlane/prompts';
import { runHandoffsCurrent } from '../planning/handoffs.ts';
import { LEGACY_RESTRICT_KEY, RESTRICT_KEY } from '@runlane/runner-core/mcp';
import {
  executionProfileOf,
  USD_MICROS,
  type JsonRecord,
  type Run,
  type Runner,
} from '@runlane/shared';
import { planApproved } from '../approvals/store.ts';
import { AppError } from '../errors.ts';
import { issueRunToken } from '../mcp/access.ts';
import type { RunPlugins } from '../plugins/runtime.ts';
import type { Assignment } from '../runners/dispatcher.ts';
import { runnerHub } from '../runners/hub.ts';
import { runnerAuthorized, supportsNoShell } from '../runners/execution.ts';
import { reserveCost } from './costs.ts';
import { modelFits } from './model-auto.ts';
import { newProjectMarker } from '../new-project/service.ts';
import { missingForNewProject } from '../new-project/fields.ts';
import { newProjectPhase } from '../new-project/state.ts';
import { followRun } from './movement.ts';
import { automationState } from './settings.ts';
import { projectBudgetSpent, runLimits } from './limits.ts';

/**
 * Per-server `timeout` of Claude Code (https://code.claude.com/docs/en/mcp): above 60 s it also
 * raises the limit for the first response of an HTTP request.
 */
const MCP_TIMEOUT_MS = 600_000;

/** An MCP server of this process as the agent reaches it. */
const endpoint = (url: string, token: string): JsonRecord => ({
  type: 'http',
  url,
  headers: { Authorization: `Bearer ${token}` },
  timeout: MCP_TIMEOUT_MS,
});

/** Hands the next queued run that fits to a runner. */
export class RunClaims {
  #ctx: AppContext;
  #journal: RunJournal;
  #ending: RunEnding;
  #service: RunCommands;

  constructor(ctx: AppContext, journal: RunJournal, ending: RunEnding, service: RunCommands) {
    this.#ctx = ctx;
    this.#journal = journal;
    this.#ending = ending;
    this.#service = service;
  }

  async claim(runner: Runner): Promise<Assignment | null> {
    const ctx = this.#ctx;
    const state = automationState(ctx);
    if (state.paused) return null;
    const active = ctx.repos.runs
      .listByStatus(ACTIVE_STATUSES)
      .filter((run) => !isParked(this.#ctx, run));
    if (active.length >= state.max_parallel) return null;

    const hub = runnerHub(ctx);
    // Bounded, ordered candidate list (HL-6); `claimQueued` below decides who gets a run.
    // What goes on with the work of an order comes before cards that have not started.
    const candidates = ctx.repos.runs.queuedCandidates(new Date().toISOString());
    const goesOn = new Set(
      candidates.filter((id) => {
        const run = ctx.repos.runs.get(id);
        return !!run?.parent_run_id && !!ctx.repos.automation.operation('run:' + id);
      }),
    );
    for (const id of [...goesOn, ...candidates.filter((c) => !goesOn.has(c))]) {
      const queued = ctx.repos.runs.get(id);
      if (queued?.status !== 'queued') continue;
      const card = ctx.repos.cards.get(queued.card_id)!;
      if (!claimAllowed(ctx, card, queued)) continue;
      if (ctx.repos.automation.operation('run:' + queued.id) && limitLock(ctx, queued)) continue;
      const project = ctx.repos.projects.get(card.project_id)!;
      const planAttempt = ctx.repos.plans.attemptForRun(queued.id);
      // Only a strict plan run already holds its money.
      if (state.budget_exhausted && !(planAttempt && ctx.repos.costs.hold(queued.id))) continue;
      if (planAttempt && planAttempt.runner_id !== runner.id) continue;
      const planRestricted = Boolean(planAttempt && NO_SHELL_KINDS.includes(card.kind));
      const profile = executionProfileOf(project.defaults);
      const queuedProfile =
        ctx.repos.jobs.findByRun(queued.id)?.payload.execution_profile ?? 'trusted';
      if (!profile || profile === 'isolated' || profile !== queuedProfile) {
        this.#ending.fail(queued, 'execution.profile_changed');
        continue;
      }
      const selectedCard = planAttempt
        ? {
            ...card,
            agent_config: {
              ...card.agent_config,
              runner_selector: { runner_id: planAttempt.runner_id },
            },
          }
        : card;
      if (!runnerMatches(this.#ctx, runner, queued, selectedCard, project)) continue;
      if (
        !modelFits(
          ctx,
          card,
          project,
          queued.executor,
          queued.model,
          runner,
          Buffer.byteLength(queued.prompt),
        )
      ) {
        const another = ctx.repos.runners
          .list()
          .some(
            (host) =>
              runnerMatches(this.#ctx, host, queued, selectedCard, project) &&
              modelFits(
                ctx,
                card,
                project,
                queued.executor,
                queued.model,
                host,
                Buffer.byteLength(queued.prompt),
              ),
          );
        if (!another) this.#ending.fail(queued, 'models.ineligible');
        continue;
      }
      // The cancelled status is visible before the runner has released its worktree.
      if (ctx.repos.runs.listByCard(card.id).some((run) => hub.hasAssignedRun(run.id))) continue;
      if (unresolved(ctx.repos.cardEvents.listByCard(card.id)).length) continue;
      const running = active.filter(
        (run) => ctx.repos.cards.get(run.card_id)!.project_id === project.id,
      );
      if (running.length >= (project.defaults.max_parallel_runs ?? 1)) continue;
      // The project's own daily budget holds only this project's queue (HL-4).
      if (projectBudgetSpent(ctx, project)) continue;
      const level = levelOf(this.#ctx, queued);
      // A new project always only plans until its repository was approved and created.
      const phase = newProjectPhase(ctx, card);
      const planning =
        phase === 'plan' || (!phase && level === 'plan' && !planApproved(ctx, queued));
      const byLevel = planning ? 'plan' : level === 'every_step' ? level : undefined;

      // The agent's session lives on the runner of the parent run.
      const parent = queued.parent_run_id ? ctx.repos.runs.get(queued.parent_run_id) : undefined;
      const resumeSession = ctx.repos.jobs.findByRun(queued.id)?.payload.resume_session === true;
      // An interrupted runner can report its session ID after the follow-up was queued.
      let session_ref = resumeSession
        ? (parent?.session_ref ?? queued.session_ref)
        : queued.session_ref;
      // Restricted runs start fresh so an earlier session cannot import its tool permissions.
      if (profile === 'no_shell' || pluginTools(this.#ctx, card).length > 0) session_ref = null;
      const home = parent?.runner_id;
      if (session_ref && home !== runner.id) {
        if (home && hub.isConnected(home)) continue;
        session_ref = null;
      }

      const limits = runLimits(ctx, card, project, queued.id);
      const maxRuntime = limits.max_runtime_min;
      let hold: ReturnType<typeof reserveCost>;
      let assignmentPrompt = queued.prompt;
      let run: Run | undefined;
      try {
        run = ctx.db.transaction(
          (tx) => {
            const repos = createRepositories(tx);
            const fresh = repos.runs.get(queued.id);
            const currentCard = repos.cards.get(card.id);
            const currentProject = repos.projects.get(project.id);
            if (
              !fresh ||
              fresh.status !== 'queued' ||
              !currentCard ||
              currentCard.archived ||
              currentCard.project_id !== project.id ||
              !currentProject ||
              currentProject.archived ||
              repos.settings.getValue('automation_paused')
            )
              return;
            if (!claimAllowed({ ...ctx, repos }, currentCard, fresh)) return;
            const job = repos.jobs.findByRun(fresh.id);
            if (!job) return;
            assertRunKnowledgeCurrent({ ...ctx, repos }, fresh.id, currentCard);
            if (
              executionProfileOf(currentProject.defaults) !== profile ||
              (job.payload.execution_profile ?? 'trusted') !== profile
            )
              return;
            if (job.payload.strict_cost_required === true && !currentProject.defaults.strict_budget)
              throw new AppError(409, 'costs.stale', 'Das strikte Budgetprofil wurde geändert.');
            const currentRunner = repos.runners.get(runner.id);
            if (
              !currentRunner ||
              !runnerMatches(
                { ...ctx, repos },
                currentRunner,
                fresh,
                {
                  ...currentCard,
                  agent_config: planAttempt ? selectedCard.agent_config : currentCard.agent_config,
                },
                currentProject,
              )
            )
              return;
            const planned = repos.plans.stepForCard(currentCard.id);
            const dispatch =
              planned &&
              dispatchPlan(
                { ...ctx, repos },
                currentCard,
                currentProject,
                currentRunner,
                undefined,
                fresh.id,
              );
            const now = new Date();
            const expiresAt = new Date(
              now.getTime() + maxRuntime * 60_000 + LEASE_MS,
            ).toISOString();
            if (dispatch) assignmentPrompt = withPlanHandoffs(fresh.prompt, dispatch.handoffs);
            if (dispatch && currentProject.defaults.strict_budget) {
              hold = repos.costs.hold(fresh.id);
              if (hold?.state !== 'held' || hold.expires_at <= now.toISOString())
                throw new AppError(409, 'costs.stale', 'Die Reservierung ist abgelaufen.');
              repos.costs.updateHold(hold, { expires_at: expiresAt });
            } else {
              hold = reserveCost(
                repos,
                currentCard,
                currentProject,
                fresh,
                currentRunner,
                now,
                expiresAt,
              );
            }
            repos.jobs.update(job.id, {
              attempts: job.attempts + 1,
              lease_until: new Date(now.getTime() + LEASE_MS).toISOString(),
            });
            // Raises the fencing epoch with the status, so reports of an earlier assignment
            // are rejected (HL-2).
            return repos.runs.claimQueued(fresh.id, { runner_id: runner.id, session_ref });
          },
          { behavior: 'immediate' },
        );
      } catch (error) {
        if (!(error instanceof AppError) || !/^(costs|planning)\./.test(error.code)) throw error;
        if (
          !['costs.insufficient', 'planning.paused', 'planning.runner_unavailable'].includes(
            error.code,
          )
        )
          this.#ending.fail(queued, error.code);
        continue;
      }
      if (!run) continue;
      // Prompts cannot stop an agent; an executor that cannot either does not get the run.
      if (byLevel && !RESTRICTABLE.includes(run.executor)) {
        this.#ending.fail(run, 'approval_level_unsupported');
        continue;
      }
      if (
        NO_SHELL_KINDS.includes(card.kind) &&
        !RESTRICTABLE.includes(run.executor) &&
        !(runner.kind === 'cloud' && run.executor === 'cloud-github')
      ) {
        this.#ending.fail(run, 'shell_lock_unsupported');
        continue;
      }
      const repo = runRepository(this.#ctx, card);
      const queuedRepo = ctx.repos.jobs.findByRun(run.id)?.payload.repo_id;
      if (queuedRepo && repo?.id !== queuedRepo) {
        const changed = systemLog('error', 'log.repository_changed');
        this.#journal.store(run, changed);
        this.#ending.fail(run, changed.payload.message);
        continue;
      }
      if (phase === 'code' && !repo) {
        this.#ending.fail(run, 'new_project_repo_missing');
        continue;
      }
      const unclear = phase === 'plan' ? missingForNewProject(ctx, card) : [];
      if (unclear.length > 0) {
        const incomplete = systemLog('error', 'log.not_ready', {
          missing: unclear.map(missingText),
        });
        this.#journal.store(run, incomplete);
        this.#ending.fail(run, incomplete.payload.message);
        continue;
      }
      let plugins: RunPlugins;
      let secrets: Record<string, string>;
      try {
        plugins = runPlugins(this.#ctx, run, card.id, pluginTools(this.#ctx, card), level);
        const noShell = profile === 'no_shell' || plugins.secretive || planRestricted;
        if (
          noShell &&
          (!RESTRICTABLE.includes(run.executor) ||
            !supportsNoShell(runner, run.executor) ||
            !runnerAuthorized(ctx, runner, project, true))
        ) {
          this.#ending.fail(run, 'shell_lock_unsupported');
          continue;
        }
        secrets = await jobSecrets(this.#ctx, run, repo, runner, noShell);
      } catch (error) {
        this.#service.log(`Geheimnis für Lauf ${run.id} fehlt`, error);
        this.#ending.fail(
          run,
          error instanceof AppError
            ? error.code.startsWith('github-app.')
              ? error.code.replace(/^github-app\./, 'github_app_')
              : error.code.startsWith('execution.')
                ? error.code
                : 'secret_unavailable'
            : 'secret_unavailable',
        );
        continue;
      }
      if (ctx.repos.runs.get(run.id)?.status !== 'claimed') continue;
      if (planAttempt && !runHandoffsCurrent(ctx, run.id)) {
        this.#service.cancel(run.id, 'system');
        continue;
      }
      const currentProject = ctx.repos.projects.get(project.id);
      const noShell = profile === 'no_shell' || plugins.secretive || planRestricted;
      const currentRunner = ctx.repos.runners.get(runner.id);
      if (
        !currentProject ||
        executionProfileOf(currentProject.defaults) !== profile ||
        !currentRunner ||
        !runnerAuthorized(ctx, currentRunner, currentProject, noShell) ||
        (noShell && !supportsNoShell(currentRunner, run.executor))
      ) {
        this.#ending.fail(run, 'execution.profile_changed');
        continue;
      }
      const currentCard = ctx.repos.cards.get(card.id);
      if (
        !currentCard ||
        !modelFits(
          ctx,
          currentCard,
          currentProject,
          run.executor,
          run.model,
          currentRunner,
          Buffer.byteLength(assignmentPrompt),
        )
      ) {
        this.#ending.fail(run, 'models.ineligible');
        continue;
      }
      try {
        assertRunKnowledgeCurrent(ctx, run.id);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        this.#ending.fail(run, error.code);
        continue;
      }
      if (!claimAllowed(ctx, currentCard, run)) {
        this.#ending.fail(run, 'automation.stale');
        continue;
      }
      if (!issueCost(this.#ctx, run, currentProject, hold, plugins.config !== null)) {
        this.#ending.fail(run, 'costs.stale');
        continue;
      }
      if (planAttempt) {
        ctx.repos.plans.attempts.update(planAttempt.id, {
          inputs_used_at: new Date().toISOString(),
        });
      }
      if (noShell) {
        const job = ctx.repos.jobs.findByRun(run.id)!;
        ctx.repos.jobs.update(job.id, {
          payload: { ...job.payload, execution_shell_locked: true },
        });
      }
      const restrict =
        byLevel ?? (noShell || NO_SHELL_KINDS.includes(card.kind) ? 'no_shell' : undefined);
      this.#journal.publish(run);
      followRun(ctx, card.id, run.id, 'started');
      const token = issueRunToken(ctx, run.id, maxRuntime);
      for (const message of plugins.skippedTexts) {
        this.#journal.store(run, systemLog('warn', message.code, message.params));
      }
      if (plugins.config) preparePlugins(this.#ctx, run.id, plugins.config);
      return {
        run,
        epoch: run.epoch,
        card: ctx.repos.cards.get(card.id)!,
        // The origin project's commands say nothing about the new repository.
        project: phase ? { ...project, defaults: {}, rules: '' } : project,
        execution_profile: noShell ? 'no_shell' : profile,
        ...(ctx.repos.jobs.findByRun(run.id)?.payload.merge_base ? { merge_base: true } : {}),
        repo,
        ...runAttachments(ctx, card.id),
        prompt: assignmentPrompt,
        public_url: ctx.config.publicUrl,
        mcp_config: {
          // Read and removed by the runner (`runner-core/src/mcp.ts`).
          ...(restrict ? { [RESTRICT_KEY]: restrict, [LEGACY_RESTRICT_KEY]: restrict } : {}),
          ...newProjectMarker(ctx, card),
          mcpServers: {
            ...(plugins.config ? { [GATEWAY_SERVER_NAME]: endpoint(PLUGINS_PATH, token) } : {}),
            [MCP_SERVER_NAME]: endpoint(MCP_PATH, token),
          },
        },
        secrets,
        limits: {
          ...limits,
          // A reservation is a second, never a looser, limit.
          ...(hold
            ? {
                max_cost_usd: hold.ceiling_micros
                  ? Math.min(limits.max_cost_usd ?? Infinity, hold.ceiling_micros / USD_MICROS)
                  : null,
                strict_cost_micros: hold.ceiling_micros,
              }
            : {}),
        },
      };
    }
    return null;
  }
}
