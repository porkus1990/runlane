/**
 * The run service (AP 2.1): queue (`jobs`), state machine (PLAN 5.6), limits (PLAN 6.9) and the
 * server side of the runner protocol (`Dispatcher`). Every run owns one `run` job from queueing
 * until its end; while a runner works on it the job's lease is renewed, an expired lease fails the
 * run. Other modules get the service with `runService(app.ctx)`.
 */
import { ensureReconciled, unresolved } from './external.ts';
import type { ErrLog } from '../log.ts';
import { createRepositories } from '@runlane/db';
import { callHash, GATEWAY_SERVER_NAME, type GatewayConfig } from '@runlane/mcp-gateway';
import {
  assertRunKnowledgeCurrent,
  knowledgeFrom,
  runKnowledgeEntries,
} from '../planning/context.ts';
import { assignmentRequired, dispatchPlan } from '../planning/dispatch.ts';
import { digest, stale } from '../planning/service.ts';
import { buildPrompt, withPlanHandoffs } from '@runlane/prompts';
import { runHandoffsCurrent } from '../planning/handoffs.ts';
import { LEGACY_RESTRICT_KEY, RESTRICT_KEY } from '@runlane/runner-core/mcp';
import {
  canTransition,
  executionProfileOf,
  USD_MICROS,
  type CostPreview,
  questionChoicesSchema,
  type QuestionChoices,
  isFinalStatus,
  RUN_STATUSES,
  type Actor,
  type Approval,
  type ApprovalLevel,
  type Card,
  type JsonRecord,
  type KnowledgeVersion,
  type Project,
  type Run,
  type RunEventData,
  type RunEventRecord,
  type Runner,
  type RunResult,
  type RunStatus,
} from '@runlane/shared';
import type { WorkCard } from '@runlane/shared/workspace';
import {
  announce,
  approvalLevel,
  approvalsOfChain,
  approvalsOfRun,
  CONTINUED,
  planApproved,
  ttlHours,
} from '../approvals/store.ts';
import { builtinToolsFor } from '@runlane/runner-core/restricted';
import { addComment, createCard } from '../board/cards.ts';
import { apiCard, cardRef } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { issueRunToken } from '../mcp/access.ts';
import { resourceLocks } from '../mcp/resources.ts';
import { pluginHost } from '../plugins/host.ts';
import { pluginRuntime, pluginService, type RunPlugins } from '../plugins/runtime.ts';
import type {
  Assignment,
  Dispatcher,
  RunArtifactMessage,
  RunEventMessage,
  RunFinishedMessage,
  RunWorkspaceMessage,
} from '../runners/dispatcher.ts';
import { runnerHub } from '../runners/hub.ts';
import { executionCurrent, runnerAuthorized, supportsNoShell } from '../runners/execution.ts';
import {
  costBalance,
  costBlocked,
  costPreview,
  reconcileCosts,
  recordCost,
  rejectCost,
  reserveCost,
  mergeUsage,
  withEstimatedCost,
  updateAttemptCost,
} from './costs.ts';
import { isStaleEpoch } from '../runners/fencing.ts';
import { chooseModel, modelFits, type ModelChoice } from './model-auto.ts';
import { appSelection, githubAppToken, isGithubApp } from '../git/github-app.ts';
import { issueGitGrant, RUNNER_GIT_PATH } from '../git/runner-grant.ts';
import { gitService } from '../git/service.ts';
import {
  createProject,
  createRepoRequest,
  finishProject,
  newProjectMarker,
  newProjectPrompt,
} from '../new-project/service.ts';
import { missingForNewProject } from '../new-project/fields.ts';
import { newProjectPhase, runRepo } from '../new-project/state.ts';
import { followRun, hasColumnFor, runActor, type Movement } from './movement.ts';
import { checkCriteria, deliverSuggestion, suggestCriteria } from './criteria.ts';
import { deliverReview, REVIEW_OF, reviewRequest } from './review.ts';
import { markRed, repairTests, testStop, type RepairSource } from './repair.ts';
import {
  atomically,
  continueOrReopen,
  reopenApproval,
  reopenQuestion,
  voidedAnswers,
} from './transitions.ts';
import { automationState, dayKey, maxRunsPerCard, spentToday } from './settings.ts';
import {
  announceParked,
  PARKED_EXPIRED,
  PARKED_WARNING_LEAD_MS,
  PARKED_WARNING_MESSAGE,
  parkedDeadline,
} from './parked.ts';
import { announce as announceApproval } from '../approvals/store.ts';
import { isWorkerToken, WORKER_LABEL, workerRunId } from '../runners/worker-token.ts';
import {
  CONFIG_REASONS,
  nextRetryDelay,
  PREPARE_RETRIES,
  prepareRetryDelay,
  retriesBefore,
} from './retry.ts';
import { mayRelease, readKeyScope, recordRelease, type KeyCaller } from './key-scope.ts';
import {
  CONNECTION_LOST,
  CONNECTION_RESTORED,
  graceMs,
  isConnectionLost,
  lateSuccessMarkers,
  lossFingerprint,
  RUN_LOST,
  RUN_RECOVERED,
} from './lost.ts';
import { exceededLimit, projectBudgetSpent, runLimits, spentTodayInProject } from './limits.ts';

/** The runner stops itself at the limit; the server waits this long before it does. */
const RUNTIME_GRACE_MS = 120_000;

/** Matches the time after which the hub gives up a silent runner (PLAN 5.6). */
export const LEASE_MS = 90_000;
/**
 * Runner event `n` is stored as `(n + 1) * SEQ_STEP`; events of the server take the numbers in
 * between, so the order is kept and repeats of the runner are recognised.
 */
const SEQ_STEP = 1000;
/** Plain words for configuration errors of a runner; other reasons are shown as they are. */
const CONFIG_TEXT: Record<string, string> = {
  missing_tools: 'Dem Runner fehlen Pflichtwerkzeuge des Projekts (siehe Laufprotokoll).',
  agent_login_missing: 'Der Agent ist auf dem Runner nicht angemeldet.',
  runner_configuration: 'Der Runner kann diesen Lauf nicht ausführen (siehe Laufprotokoll).',
};
/** `exit_reason` of runs that were stopped because the server shuts down (HO-2). */
export const INTERRUPTED_BY_SHUTDOWN = 'interrupted_by_shutdown';

export const ACTIVE_STATUSES = RUN_STATUSES.filter((s) => s !== 'queued' && !isFinalStatus(s));
const OPEN_STATUSES = RUN_STATUSES.filter((s) => !isFinalStatus(s));
/** `reason` of the status event of a question asked with `runlane.ask_user`. */
const ASKED = 'ask_user';
/** `exit_reason` of a run whose question was answered; the next run continues it. */
const ANSWERED = 'answered';
/** `exit_reason` of a run whose approval was decided; the next run continues it. */
const DECIDED = 'decided';
/** `exit_reason` of a run whose agent reported that the task was not carried out. */
const NOT_COMPLETED = 'not_completed';
/** Kinds that only count as done if the agent said so: nothing else shows what happened. */
const CONFIRMED_KINDS = ['action', 'research'];
/** Executors that can take tools away from the agent, as `plan` and `every_step` need. */
const SWEEP_LOSS_LIMIT = 200;
const RESTRICTABLE = ['claude-code', 'agent-sdk', 'fake'];
/** Name of the Runlane server in the MCP configuration of a run. */
export const MCP_SERVER_NAME = 'werkbank';
/** Relative: the runner prefixes the address under which it reaches the server. */
export const MCP_PATH = '/api/mcp';
/** The approval gate over HTTP, for the run token. */
export const GATE_PATH = `${MCP_PATH}/gateway`;
/** The plugin gateway of the run (`modules/mcp.ts`). */
export const PLUGINS_PATH = `${MCP_PATH}/plugins`;
/** Kinds whose agents work with mail, calendars and web pages, not with a shell (AP 6.7a). */
const NO_SHELL_KINDS = ['action', 'research'];
const executionBlocked = (code: 'unknown_profile' | 'vm_unavailable' | 'no_shell_executor') =>
  new AppError(
    422,
    'execution.' + code,
    {
      unknown_profile: 'Das Ausführungsprofil dieses Projekts ist ungültig.',
      vm_unavailable: 'Für dieses Projekt ist kein freigegebener kurzlebiger VM-Runner verfügbar.',
      no_shell_executor: 'Der gewählte Agent unterstützt keine Läufe ohne Shell.',
    }[code],
  );
/**
 * Per-server `timeout` of Claude Code (https://code.claude.com/docs/en/mcp): above 60 s it also
 * raises the limit for the first response of an HTTP request.
 */
const MCP_TIMEOUT_MS = 600_000;

export interface ApprovalInput {
  kind: Approval['kind'];
  title: string;
  /** What is shown to the human; `hash` binds the decision to it. */
  request: JsonRecord;
  /** Text for the card. */
  text: string;
}

export type RunSummary = Omit<Run, 'prompt'>;
export const runSummary = ({ prompt: _prompt, ...run }: Run): RunSummary => run;

export interface EnqueueOptions {
  actor: Actor;
  planAssignment?: { operation_id: string; revision: number; runner_id: string };
  /** Run this one continues: rework (with `feedback`) or retry. */
  parent?: Run | null;
  feedback?: string;
  /** Set for the run that replaces one interrupted by a shutdown: no new attempt, no daily limit. */
  requeue?: boolean;
  /** Repeat of a run that changed nothing (P4-3): does not count against the daily limit. */
  automaticRetry?: boolean;
  /** Automatic rework after red tests or CI (P4-4); limited by `repair_rounds`. */
  repair?: RepairSource;
  /** Rework a person asked for: does not count against the daily limit. */
  byPerson?: boolean;
  /** Earliest start (ISO) of an automatic retry after a transient failure (HL-7). */
  notBefore?: string;
  /** Set for the run that continues one with an answered question. */
  answer?: { question: string; answer: string };
  /** Set for the run that continues one after a decision on an approval. */
  approval?: Approval;
  /** Level of the run that is continued. */
  level?: ApprovalLevel;
  /** Settings of the column that triggered the run. */
  trigger?: {
    executor?: string | undefined;
    model?: string | undefined;
    approval_level?: ApprovalLevel | undefined;
  } | null;
}

type EventListener = (event: RunEventRecord) => void;

/** An MCP server of this process as the agent reaches it. */
const endpoint = (url: string, token: string): JsonRecord => ({
  type: 'http',
  url,
  headers: { Authorization: `Bearer ${token}` },
  timeout: MCP_TIMEOUT_MS,
});

export class RunService implements Dispatcher {
  #ctx: AppContext;
  #listeners = new Map<string, Set<EventListener>>();
  #budgetWarned = '';
  /** Source of the backoff jitter; replaced in tests. */
  random: () => number = Math.random;
  #creating = new Set<string>();
  /** Called whenever a run ends. */
  onRunEnded: (run: Run) => void = () => {};
  log: ErrLog = () => {};

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
  }

  // Queue

  preview(card: Card, units?: Parameters<typeof costPreview>[5]): CostPreview {
    const { repos } = this.#ctx;
    const project = repos.projects.get(card.project_id);
    if (!project) throw notFound();
    const executor =
      card.agent_config.executor ?? project.defaults.executor ?? this.#fallback(null, card);
    const model =
      card.agent_config.model ?? project.defaults.model ?? repos.settings.getValue('default_model');
    const level = approvalLevel(card, project);
    const prompt = this.#prompt(card, project, level, null, runKnowledgeEntries(this.#ctx, card));
    const { cost, selection } = this.#modelChoice(
      this.#ctx,
      card,
      project,
      executor,
      model,
      prompt,
      units,
    );
    return { ...cost, model_selection: selection };
  }

  /** The queued or working run of a card, if any. */
  openRun(cardId: string): Run | undefined {
    return this.#ctx.repos.runs.listByCard(cardId).find((run) => !isFinalStatus(run.status));
  }

  get(runId: string): Run {
    const run = this.#ctx.repos.runs.get(runId);
    if (!run) throw notFound();
    return run;
  }

  /** Creates a queued run with its job and offers it to the runners. */
  enqueue(cardId: string, options: EnqueueOptions): Run {
    const ctx = this.#ctx;
    const card = ctx.repos.cards.get(cardId);
    if (!card) throw notFound();
    const project = ctx.repos.projects.get(card.project_id)!;
    if (card.archived || project.archived) {
      throw new AppError(409, 'board.card_archived', 'Die Karte ist archiviert.');
    }
    const assignment = options.planAssignment;
    if (Boolean(ctx.repos.plans.stepForCard(card.id)) !== Boolean(assignment))
      throw assignmentRequired();
    const payloadDigest = assignment && digest(['dispatch', card.id, assignment]);
    const replay = (repos: typeof ctx.repos) => {
      if (!assignment) return undefined;
      const operation = repos.planningOperations.find(
        project.id,
        options.actor,
        assignment.operation_id,
      );
      if (!operation) return undefined;
      if (operation.payload_digest !== payloadDigest) throw stale();
      const run = repos.runs.get(operation.target_id);
      if (!run || run.card_id !== card.id) throw stale();
      return run;
    };
    const previous = replay(ctx.repos);
    if (previous) return previous;
    const knowledge = runKnowledgeEntries(ctx, card);
    if (options.parent && (options.answer || options.approval || options.feedback !== undefined)) {
      assertRunKnowledgeCurrent(ctx, options.parent.id, card);
    }
    const executionProfile = executionProfileOf(project.defaults);
    if (!executionProfile) throw executionBlocked('unknown_profile');
    if (executionProfile === 'isolated') throw executionBlocked('vm_unavailable');
    if (this.openRun(card.id)) {
      throw new AppError(409, 'runs.active', 'Für diese Karte läuft schon ein Lauf.');
    }
    const repo = this.#repo(card);
    if (
      card.kind === 'code' &&
      !repo &&
      (card.agent_config.repo_id ||
        ctx.repos.projectRepos.listByProject(card.project_id).length > 1)
    )
      throw new AppError(
        409,
        'runs.not_ready',
        'Bitte ein eindeutiges Repository für diese Karte wählen.',
        { missing: ['Repository'] },
      );
    if (repo?.provider === 'github' && repo.connection_id && isGithubApp(ctx, repo.connection_id)) {
      appSelection(ctx, repo.connection_id, repo);
    }
    const parentId = options.parent?.id;
    const stopping = parentId && runnerHub(ctx).hasAssignedRun(parentId) ? parentId : undefined;
    ensureReconciled(ctx, card.id, stopping);
    const earlier = ctx.repos.runs.listByCard(card.id);
    if (earlier.some(({ id }) => ctx.repos.costs.hold(id)?.state === 'uncertain')) {
      throw new AppError(
        422,
        'costs.unsettled',
        'Für einen früheren Versuch fehlt die Endabrechnung.',
      );
    }
    const zone = ctx.repos.settings.getValue('timezone');
    const today = dayKey(new Date(), zone);
    const limit = maxRunsPerCard(ctx);
    // Answering a question is not a new attempt that could loop on its own.
    const automatic = new Set(
      ctx.repos.cardEvents
        .listByCard(card.id)
        .flatMap((e) => (e.type === 'run_queued' && e.payload.uncounted ? [e.payload.run_id] : [])),
    );
    const counted = earlier.filter(
      (r) =>
        dayKey(new Date(r.created_at), zone) === today &&
        !automatic.has(r.id) &&
        !(
          r.parent_run_id &&
          [...CONTINUED, INTERRUPTED_BY_SHUTDOWN].includes(
            ctx.repos.runs.get(r.parent_run_id)?.exit_reason ?? '',
          )
        ),
    );
    const uncounted = Boolean(options.automaticRetry || options.repair || options.byPerson);
    const free = options.answer || options.approval || options.requeue || uncounted;
    if (!free && counted.length >= limit) {
      throw new AppError(
        409,
        'runs.daily_limit',
        `Für diese Karte sind heute schon ${limit} Läufe gestartet worden.`,
        { limit },
      );
    }

    const { parent = null, feedback, answer, approval, trigger } = options;
    const requestedLevel = options.level ?? approvalLevel(card, project, trigger?.approval_level);
    const level =
      project.defaults.independent_approval && requestedLevel === 'none'
        ? 'external'
        : requestedLevel;
    const config = card.agent_config;
    const model =
      config.model ??
      trigger?.model ??
      project.defaults.model ??
      ctx.repos.settings.getValue('default_model');
    const executor =
      config.executor ??
      trigger?.executor ??
      project.defaults.executor ??
      this.#fallback(parent, card);
    const prompt = this.#prompt(
      card,
      project,
      level,
      parent,
      knowledge,
      feedback,
      answer,
      approval,
    );
    if (executionProfile === 'no_shell' && !RESTRICTABLE.includes(executor)) {
      throw executionBlocked('no_shell_executor');
    }
    const strictCostRequired = project.defaults.strict_budget === true;
    if (costBlocked(ctx.repos, executor)) rejectCost('blocked');
    // Rework, answers and decisions continue the agent's session. Skipping to a new
    // project skeleton or explicitly retrying starts a new session.
    const resumeSession =
      (feedback !== undefined || answer || approval) && approval?.kind !== 'create_repo';
    const { run, replayed } = ctx.db.transaction(
      (tx) => {
        const repos = createRepositories(tx);
        const existing = replay(repos);
        if (existing) return { run: existing, replayed: true };
        const currentCard = repos.cards.get(card.id);
        const currentProject = repos.projects.get(project.id);
        const runner = assignment && repos.runners.get(assignment.runner_id);
        if (assignment && (!currentCard || !currentProject || !runner)) throw notFound();
        const dispatch =
          assignment &&
          dispatchPlan(
            { ...ctx, repos },
            currentCard!,
            currentProject!,
            runner!,
            assignment.revision,
          );
        const selected = dispatch
          ? {
              ...dispatch.costCard,
              agent_config: {
                ...dispatch.costCard.agent_config,
                runner_selector: { runner_id: runner!.id },
              },
            }
          : card;
        if (dispatch && !this.#matches(runner!, { executor }, selected, currentProject!))
          throw assignmentRequired();
        const { selection, cost } = this.#modelChoice(
          { ...ctx, repos },
          selected,
          currentProject ?? project,
          executor,
          model,
          dispatch ? withPlanHandoffs(prompt, dispatch.handoffs) : prompt,
        );
        if (
          cost.reason &&
          (strictCostRequired || ['blocked', 'insufficient'].includes(cost.reason))
        )
          rejectCost(cost.reason);
        if (selection.blocked)
          throw new AppError(
            422,
            'models.ineligible',
            'Für diesen Auftrag ist kein passendes Modell verfügbar.',
          );
        const created = repos.runs.create({
          card_id: card.id,
          attempt: (earlier.at(-1)?.attempt ?? 0) + 1,
          executor,
          model: selection.model,
          prompt,
          session_ref: resumeSession ? (parent?.session_ref ?? null) : null,
          parent_run_id: parent?.id ?? null,
          not_before: options.notBefore ?? null,
        });
        repos.jobs.create({
          type: 'run',
          run_id: created.id,
          run_at: options.notBefore ?? new Date().toISOString(),
          payload: {
            approval_level: level,
            execution_profile: executionProfile,
            ...(card.kind === 'code' && repo ? { repo_id: repo.id } : {}),
            ...(resumeSession && { resume_session: true }),
            ...(feedback !== undefined && card.kind === 'code' ? { merge_base: true } : {}),
            ...(strictCostRequired ? { strict_cost_required: true } : {}),
            ...(dispatch && !strictCostRequired
              ? { soft_max_cost_usd: dispatch.costCard.agent_config.max_cost_usd }
              : {}),
          },
        });
        // Something follows a run that was given up: its old assignment is stale from now on.
        for (const event of repos.cardEvents.listByCard(card.id)) {
          if (event.type !== RUN_LOST) continue;
          const given = repos.runs.get(String(event.payload.run_id));
          if (given && given.epoch === event.payload.epoch)
            repos.runs.update(given.id, { epoch: (given.epoch ?? 0) + 1 });
        }
        repos.cardEvents.create({
          card_id: card.id,
          type: 'run_queued',
          actor: options.actor,
          payload: {
            run_id: created.id,
            attempt: created.attempt,
            ...(uncounted ? { uncounted: true } : {}),
            ...(options.repair ? { repair: options.repair } : {}),
            ...(options.byPerson ? { person: true } : {}),
            ...(selection.independent_review ? { independent_review: true } : {}),
          },
        });
        if (knowledge.length)
          repos.runKnowledge.create({ run_id: created.id, refs: knowledgeFrom(knowledge) });
        if (assignment && dispatch) {
          const now = new Date();
          reserveCost(
            repos,
            dispatch.costCard,
            currentProject!,
            created,
            runner!,
            now,
            new Date(now.getTime() + LEASE_MS).toISOString(),
          );
          if (!strictCostRequired) {
            const usd = dispatch.costCard.agent_config.max_cost_usd!;
            addComment(
              { ...ctx, repos },
              created.card_id,
              {
                kind: 'comment',
                body: `Weiche Kostengrenze ${usd.toFixed(2)} USD aus der Planschätzung. Sie ist nicht garantiert: Der Lauf wird beendet, sobald die gemeldeten Kosten darüber liegen.`,
              },
              'system',
            );
          }
          repos.plans.attempts.create({
            plan_step_id: dispatch.step.id,
            run_id: created.id,
            runner_id: assignment.runner_id,
            attempt_no: dispatch.attempt,
            requested_by: options.actor,
            handoff_inputs: dispatch.inputs,
            inputs_received_at: now.toISOString(),
          });
          repos.planningOperations.create({
            project_id: project.id,
            actor: options.actor,
            operation_id: assignment.operation_id,
            payload_digest: payloadDigest!,
            target_id: created.id,
            version: assignment.revision,
          });
        }
        return { run: created, replayed: false };
      },
      { behavior: 'immediate' },
    );
    if (replayed) return run;
    this.#publish(run);
    // Not inside a surrounding transaction: a runner could claim what is not committed yet.
    ctx.events.defer(() => runnerHub(ctx).wake());
    return run;
  }

  /** "Erneut": a fresh run after one that did not succeed. */
  retry(runId: string, actor: Actor): Run {
    const parent = this.get(runId);
    if (!['failed', 'cancelled', 'timed_out'].includes(parent.status)) {
      throw new AppError(409, 'runs.not_finished', 'Dieser Lauf kann nicht wiederholt werden.');
    }
    // After a usage limit the next run waits for its reset, also when a person asks for it.
    const reset = parent.exit_reason === 'usage_limit' ? this.#usageReset(parent) : null;
    return this.enqueue(parent.card_id, {
      actor,
      parent,
      ...(reset && Date.parse(reset) > Date.now() ? { notBefore: reset } : {}),
    });
  }

  /** When the provider's limit of this run resets, as the runner reported it. */
  #usageReset(run: Run): string | null {
    const event = this.#ctx.repos.cardEvents
      .listByCard(run.card_id)
      .findLast((e) => e.type === 'usage_limit' && e.payload.run_id === run.id);
    return typeof event?.payload.reset_at === 'string' ? event.payload.reset_at : null;
  }

  /** "Nachbessern": continues on the same branch and session with the given feedback. */
  rework(runId: string, feedback: string, actor: Actor): Run {
    const parent = this.get(runId);
    if (!isFinalStatus(parent.status)) {
      throw new AppError(409, 'runs.active', 'Für diese Karte läuft schon ein Lauf.');
    }
    const byPerson = actor.startsWith('user:');
    const run = this.enqueue(parent.card_id, { actor, parent, feedback, byPerson });
    addComment(this.#ctx, parent.card_id, { body: feedback, kind: 'comment' }, actor);
    return run;
  }

  interrupt(runId: string, actor: Actor): Run {
    const run = this.get(runId);
    if (run.status !== 'running')
      throw new AppError(409, 'runs.not_active', 'Der Lauf ist nicht aktiv.');
    this.#trackRunnerStop(run);
    this.#store(run, { type: 'status', payload: { status: 'cancelled', reason: actor } });
    const stopped = this.#end(run, 'cancelled', 'interrupted', false);
    runnerHub(this.#ctx).cancel(run.id);
    followRun(this.#ctx, run.card_id, run.id, 'waiting');
    return stopped;
  }

  cancel(runId: string, actor: Actor): Run {
    const run = this.get(runId);
    if (isFinalStatus(run.status)) {
      throw new AppError(409, 'runs.not_active', 'Der Lauf ist schon beendet.');
    }
    this.#trackRunnerStop(run);
    this.#store(run, { type: 'status', payload: { status: 'cancelled', reason: actor } });
    const cancelled = this.#end(run, 'cancelled', 'cancelled');
    runnerHub(this.#ctx).cancel(run.id);
    return cancelled;
  }

  /** Answer to a question of the agent. */
  answer(
    runId: string,
    text: string,
    actor: Actor,
    input: { question_id?: string | undefined; option_id?: string | undefined } = {},
  ): Run {
    const run = this.get(runId);
    if (run.status !== 'needs_input') {
      throw new AppError(409, 'runs.not_waiting', 'Der Lauf wartet nicht auf eine Antwort.');
    }
    assertRunKnowledgeCurrent(this.#ctx, run.id);
    const voided = voidedAnswers(this.#ctx, run.card_id);
    const thread = this.#ctx.repos.cardComments.listByCard(run.card_id);
    const latest = thread.findLast(
      (c) =>
        (c.kind === 'question' && c.author === runActor(run.id)) ||
        (c.kind === 'answer' && !voided.has(c.id)),
    );
    if (latest?.kind === 'answer' || (input.question_id && input.question_id !== latest?.id)) {
      throw new AppError(409, 'runs.not_waiting', 'Diese Frage ist nicht mehr offen.');
    }
    if (input.option_id) {
      const event = this.#ctx.repos.cardEvents
        .listByCard(run.card_id)
        .findLast(
          (e) =>
            e.type === 'question_options' &&
            e.actor === runActor(run.id) &&
            e.payload.question_id === input.question_id,
        );
      const choices = questionChoicesSchema.safeParse(event?.payload.choices);
      if (
        !input.question_id ||
        !choices.success ||
        !choices.data.options.some((o) => o.id === input.option_id)
      ) {
        throw new AppError(409, 'runs.not_waiting', 'Diese Auswahl ist nicht mehr aktuell.');
      }
    }
    const clean = this.#ctx.redactor.redact(text);
    if (this.#openQuestion(run.id)) {
      return atomically(this.#ctx, () => this.#answerQuestion(run, clean, actor));
    }
    if (!runnerHub(this.#ctx).input(run.id, clean)) {
      throw new AppError(409, 'runs.runner_offline', 'Der Runner ist gerade nicht verbunden.');
    }
    this.#store(run, { type: 'message', payload: { role: 'user', text: clean } });
    addComment(this.#ctx, run.card_id, { body: clean, kind: 'answer' }, actor);
    return run;
  }

  // Werkzeuge of the agent (MCP, AP 2.4)

  /**
   * Puts the question on the card and waits for the answer. The agent ends its turn afterwards;
   * the answer starts a run that continues the session (D-95).
   */
  askUser(runId: string, question: string, choices?: QuestionChoices): void {
    const run = this.get(runId);
    if (this.#openQuestion(run.id)) {
      throw new AppError(409, 'runs.active', 'Es ist schon eine Rückfrage offen.');
    }
    const body = this.#ctx.redactor.redact(question);
    const redact = (value: string) => this.#ctx.redactor.redact(value);
    const safe =
      choices &&
      questionChoicesSchema.parse({
        ...choices,
        options: choices.options.map((o) => ({
          ...o,
          label: redact(o.label),
          answer: redact(o.answer),
          consequence: o.consequence && redact(o.consequence),
        })),
        rationale: choices.rationale && redact(choices.rationale),
      });
    const comment = addComment(
      this.#ctx,
      run.card_id,
      { body, kind: 'question' },
      runActor(run.id),
    );
    if (safe)
      this.#ctx.repos.cardEvents.create({
        card_id: run.card_id,
        type: 'question_options',
        actor: runActor(run.id),
        payload: { question_id: comment.id, choices: safe },
      });
    this.#store(run, { type: 'status', payload: { status: 'needs_input', reason: ASKED } });
    this.#advance(run, 'needs_input', body);
  }

  hasOpenQuestion(runId: string): boolean {
    return this.#openQuestion(runId);
  }

  /** The level a working run was queued with. */
  levelOf(run: Run): ApprovalLevel {
    const stored = this.#ctx.repos.jobs.findByRun(run.id)?.payload.approval_level;
    if (stored) return stored as ApprovalLevel;
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    return approvalLevel(card, this.#ctx.repos.projects.get(card.project_id)!);
  }

  /**
   * Creates the approval (or returns the pending one) and lets the run wait for it. The agent ends
   * its turn; the decision starts a run that continues the session, so waiting costs no runtime.
   */
  requestApproval(runId: string, input: ApprovalInput): Approval {
    const ctx = this.#ctx;
    const run = this.get(runId);
    const pending = ctx.repos.approvals.listPending().find((a) => a.run_id === run.id);
    if (pending) return pending;
    // While a new project is planned, whatever is asked for becomes the gate before the
    // repository is created, with what would be created put together by the server.
    const card = ctx.repos.cards.get(run.card_id)!;
    const gate =
      (input.kind === 'plan' || input.kind === 'create_repo') &&
      newProjectPhase(ctx, card) === 'plan';
    const text = typeof input.request.text === 'string' ? input.request.text : input.text;
    const clean = ctx.redactor.redactDeep(gate ? createRepoRequest(ctx, card, text) : input);
    // Kept for the run that continues: the job, and with it a column's level, is gone by then.
    clean.request.level = this.levelOf(run);
    const approval = ctx.repos.approvals.create({
      run_id: run.id,
      card_id: run.card_id,
      kind: clean.kind,
      request: { ...clean.request, title: clean.title },
      status: 'pending',
      expires_at: new Date(Date.now() + ttlHours(ctx) * 3_600_000).toISOString(),
    });
    this.#store(run, {
      type: 'approval',
      payload: { approval_id: approval.id, status: 'pending' },
    });
    addComment(
      ctx,
      run.card_id,
      {
        body: `Freigabe angefordert: ${clean.title}\n\n${clean.text}`.trim(),
        kind: clean.kind === 'plan' || clean.kind === 'create_repo' ? 'plan' : 'comment',
      },
      runActor(run.id),
    );
    this.#advance(run, 'awaiting_approval', undefined);
    announce(ctx, 'requested', approval);
    return approval;
  }

  /** A human decided. A run whose agent is still ending its turn is picked up at `finished`. */
  decided(approval: Approval, actor: Actor): void {
    const run = this.get(approval.run_id);
    this.#store(run, {
      type: 'approval',
      payload: { approval_id: approval.id, status: approval.status },
    });
    if (this.#parked(run)) this.#decide(run, approval, actor);
  }

  /** The request ran out: the run is paused, not failed. */
  expired(approval: Approval): void {
    const run = this.get(approval.run_id);
    if (isFinalStatus(run.status)) return;
    this.#store(run, {
      type: 'approval',
      payload: { approval_id: approval.id, status: 'expired' },
    });
    addComment(
      this.#ctx,
      run.card_id,
      { body: 'Die Freigabe ist abgelaufen. Der Lauf ist pausiert.', kind: 'comment' },
      'system',
    );
  }

  /** "Fortsetzen" of a paused run: the agent has to ask again. */
  resume(approval: Approval, actor: Actor): Run {
    const run = this.get(approval.run_id);
    if (!this.#parked(run)) {
      throw new AppError(409, 'runs.not_waiting', 'Der Lauf ist nicht pausiert.');
    }
    return atomically(this.#ctx, () => this.#continueAfter(run, approval, actor));
  }

  /** A research run that only proposes acceptance criteria (P4-6). */
  suggestCriteria(cardId: string, actor: Actor) {
    const card = this.#ctx.repos.cards.get(cardId)!;
    const wanted = card.agent_config.executor;
    const executor = wanted && RESTRICTABLE.includes(wanted) ? wanted : 'claude-code';
    return atomically(this.#ctx, () => suggestCriteria(this.#ctx, this, card, executor, actor));
  }

  /** `report_result`: kept on the run and merged with what the runner reports at the end. */
  report(runId: string, result: RunResult): void {
    const run = this.get(runId);
    this.#publish(
      this.#ctx.repos.runs.update(run.id, { result: this.#ctx.redactor.redactDeep(result) })!,
    );
  }

  // Dispatcher

  async claim(runner: Runner): Promise<Assignment | null> {
    const ctx = this.#ctx;
    const state = automationState(ctx);
    if (state.paused) return null;
    const active = ctx.repos.runs.listByStatus(ACTIVE_STATUSES).filter((run) => !this.#parked(run));
    if (active.length >= state.max_parallel) return null;

    const hub = runnerHub(ctx);
    // Bounded, ordered candidate list (HL-6); `claimQueued` below decides who gets a run.
    for (const id of ctx.repos.runs.queuedCandidates(new Date().toISOString())) {
      const queued = ctx.repos.runs.get(id);
      if (queued?.status !== 'queued') continue;
      const card = ctx.repos.cards.get(queued.card_id)!;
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
        this.#fail(queued, 'execution.profile_changed');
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
      if (!this.#matches(runner, queued, selectedCard, project)) continue;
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
              this.#matches(host, queued, selectedCard, project) &&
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
        if (!another) this.#fail(queued, 'models.ineligible');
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
      const level = this.levelOf(queued);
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
      if (profile === 'no_shell' || this.#pluginTools(card).length > 0) session_ref = null;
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
            if (!currentRunner) return;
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
          this.#fail(queued, error.code);
        continue;
      }
      if (!run) continue;
      // Prompts cannot stop an agent; an executor that cannot either does not get the run.
      if (byLevel && !RESTRICTABLE.includes(run.executor)) {
        this.#fail(run, 'approval_level_unsupported');
        continue;
      }
      if (
        NO_SHELL_KINDS.includes(card.kind) &&
        !RESTRICTABLE.includes(run.executor) &&
        !(runner.kind === 'cloud' && run.executor === 'cloud-github')
      ) {
        this.#fail(run, 'shell_lock_unsupported');
        continue;
      }
      const repo = this.#repo(card);
      const queuedRepo = ctx.repos.jobs.findByRun(run.id)?.payload.repo_id;
      if (queuedRepo && repo?.id !== queuedRepo) {
        this.#fail(run, 'Repository hat sich geändert. Bitte neu starten.');
        continue;
      }
      if (phase === 'code' && !repo) {
        this.#fail(run, 'new_project_repo_missing');
        continue;
      }
      const unclear = phase === 'plan' ? missingForNewProject(ctx, card) : [];
      if (unclear.length > 0) {
        this.#fail(run, `Es fehlt ${unclear.join(', ')}.`);
        continue;
      }
      let plugins: RunPlugins;
      let secrets: Record<string, string>;
      try {
        plugins = this.#plugins(run, card.id, this.#pluginTools(card), level);
        const noShell = profile === 'no_shell' || plugins.secretive || planRestricted;
        if (
          noShell &&
          (!RESTRICTABLE.includes(run.executor) ||
            !supportsNoShell(runner, run.executor) ||
            !runnerAuthorized(ctx, runner, project, true))
        ) {
          this.#fail(run, 'shell_lock_unsupported');
          continue;
        }
        secrets = await this.#secrets(run, repo, runner, noShell);
      } catch (error) {
        this.log(`Geheimnis für Lauf ${run.id} fehlt`, error);
        this.#fail(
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
        this.cancel(run.id, 'system');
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
        this.#fail(run, 'execution.profile_changed');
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
        this.#fail(run, 'models.ineligible');
        continue;
      }
      try {
        assertRunKnowledgeCurrent(ctx, run.id);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        this.#fail(run, error.code);
        continue;
      }
      if (!this.#issueCost(run, currentProject, hold, plugins.config !== null)) {
        this.#fail(run, 'costs.stale');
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
      this.#publish(run);
      followRun(ctx, card.id, run.id, 'started');
      const token = issueRunToken(ctx, run.id, maxRuntime);
      for (const message of plugins.skipped) {
        this.#store(run, { type: 'log', payload: { level: 'warn', message } });
      }
      if (plugins.config) this.#preparePlugins(run.id, plugins.config);
      return {
        run,
        epoch: run.epoch,
        card: ctx.repos.cards.get(card.id)!,
        // The origin project's commands say nothing about the new repository.
        project: phase ? { ...project, defaults: {}, rules: '' } : project,
        execution_profile: noShell ? 'no_shell' : profile,
        ...(ctx.repos.jobs.findByRun(run.id)?.payload.merge_base ? { merge_base: true } : {}),
        repo,
        prompt: assignmentPrompt,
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
                  ? Math.min(limits.max_cost_usd, hold.ceiling_micros / USD_MICROS)
                  : null,
                strict_cost_micros: hold.ceiling_micros,
              }
            : {}),
        },
      };
    }
    return null;
  }

  async workspace(runnerId: string, message: RunWorkspaceMessage): Promise<void> {
    const run = this.#own(runnerId, message.run_id, message);
    if (!run) return;
    const updated = this.#ctx.repos.runs.update(run.id, {
      workdir: message.workdir,
      branch: message.branch,
    })!;
    this.#publish(updated);
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    // A new project's branch belongs to another repository.
    if (card.kind !== 'new_project' && message.branch && card.branch !== message.branch) {
      const project = this.#ctx.repos.projects.get(card.project_id)!;
      const changed = this.#ctx.repos.cards.update(card.id, { branch: message.branch })!;
      this.#ctx.events.publish({
        type: 'card.updated',
        project_id: project.id,
        data: { card: apiCard(project, changed), actor: runActor(run.id) },
      });
    }
  }

  async event(runnerId: string, message: RunEventMessage): Promise<void> {
    const run = this.#own(runnerId, message.run_id, message);
    if (!run) return;
    const seq = (message.seq + 1) * SEQ_STEP;
    const { event } = message;
    const counted =
      event.type === 'usage'
        ? withEstimatedCost(this.#ctx.repos, run, mergeUsage(run.usage, event.payload))
        : null;
    if (event.type === 'usage') {
      this.#applyCost(run, 'runner:' + seq, 'usage', counted?.cost_usd);
    }
    if (this.#ctx.repos.runEvents.findBySeq(run.id, seq)) return;
    this.#store(run, event, seq);
    // Late events of a cancelled or lost run are kept for the transcript only.
    if (isFinalStatus(run.status)) return;
    this.#lease(run.id);
    // A terminal that is now ready for an answer that came early.
    if (event.type === 'status' && event.payload.status === 'needs_input') {
      const early = this.#openQuestion(run.id) ? this.#dialog(run).answer : null;
      if (early !== null) runnerHub(this.#ctx).input(run.id, early);
    }
    if (event.type === 'status') {
      this.#advance(run, event.payload.status, event.payload.reason);
    } else if (event.type === 'usage') {
      const updated = this.#ctx.repos.runs.update(run.id, {
        usage: counted,
      })!;
      this.#publish(updated);
      this.#checkBudget();
      this.#enforceLimits(updated);
    }
  }

  async artifact(runnerId: string, message: RunArtifactMessage): Promise<void> {
    const run = this.#own(runnerId, message.run_id, message);
    if (!run) return;
    this.#store(run, {
      type: 'artifact',
      payload: { name: message.name, sha256: message.sha256 },
    });
  }

  async finished(runnerId: string, message: RunFinishedMessage): Promise<void> {
    const run = this.#own(runnerId, message.run_id, message);
    if (!run) {
      // Fenced report of a run that was already given up: it changes nothing but the cost ledger,
      // because the money it names was spent.
      const given = this.#ctx.repos.runs.get(message.run_id);
      if (given?.runner_id === runnerId && isFinalStatus(given.status)) {
        this.#bookFinishCost(given, message);
        this.#checkBudget();
      }
      return;
    }
    const merged = message.usage ? mergeUsage(run.usage, message.usage) : run.usage;
    // Tokens without a price: estimated, booked and shown as such (P4-8).
    const usage = withEstimatedCost(this.#ctx.repos, run, merged);
    this.#bookFinishCost(run, usage?.cost_estimated ? { ...message, usage } : message);
    const reported = run.result;
    let result = this.#ctx.redactor.redactDeep(message.result);
    // The agent's report wins over its last message; tests and pull request come from the runner.
    if (reported) {
      const { tests, pr_url } = result ?? {};
      // Notes of the runner (e.g. tests not run) stay next to the agent's.
      const open_points = [
        ...new Set([...(reported.open_points ?? []), ...(result?.open_points ?? [])]),
      ];
      result = {
        ...result,
        ...reported,
        ...(open_points.length > 0 && { open_points }),
        ...(tests && { tests }),
        ...(pr_url && { pr_url }),
      };
    }
    const session_ref = message.session_ref ?? run.session_ref;
    if (this.#adoptLate(run, message, { usage, result, session_ref })) return;
    if (isFinalStatus(run.status)) {
      // A confirmed process exit alone does not establish whether a cancelled shell already wrote;
      // a run that never left `prepare` had no shell yet.
      if (
        (message.status === 'succeeded' || message.phase === 'prepare') &&
        message.exit_reason !== 'stop_unconfirmed' &&
        message.exit_reason !== 'run_not_found'
      ) {
        const { cardEvents } = this.#ctx.repos;
        const stop = unresolved(cardEvents.listByCard(run.card_id)).find(
          (event) => event.payload.run_id === run.id && event.payload.awaiting_receipt === true,
        );
        if (stop) {
          cardEvents.create({
            card_id: run.card_id,
            actor: 'system',
            type: 'external_confirmed',
            payload: { run_id: run.id, operation_id: stop.id },
          });
        }
      }
      // Cancelled or given up on the server: keep what the runner still knows, above all the cost.
      this.#publish(
        this.#ctx.repos.runs.update(run.id, {
          usage,
          result: run.result ?? result,
          session_ref,
        })!,
      );
      this.#checkBudget();
      return;
    }
    const updated = this.#ctx.repos.runs.update(run.id, { usage, result, session_ref })!;
    // Before the agent or the setup command started, and for a runner lacking what the run needs,
    // there is nothing to check outside (P4-3).
    const configuration = CONFIG_REASONS.has(message.exit_reason ?? '');
    const untouched = message.phase === 'prepare' || configuration;
    if (message.exit_reason === 'stop_unconfirmed' && run.executor !== 'fake' && !untouched) {
      this.#recordRunnerEffects(updated);
    }
    if (unresolved(this.#ctx.repos.cardEvents.listByCard(run.card_id)).length) {
      this.#fail(updated, 'external_unknown');
      this.#checkBudget();
      return;
    }
    if (message.status === 'succeeded' && this.#openQuestion(run.id)) {
      this.#park(updated);
      this.#checkBudget();
      return;
    }
    // Waiting for a decision is no failure, also if the agent did not stop in time.
    if (message.status === 'succeeded' || message.status === 'timed_out') {
      // A call that was approved and executed while the agent still worked needs no new run.
      const approval =
        approvalsOfRun(this.#ctx, run.id)
          .filter((a) => !a.request.used_at)
          .at(-1) ?? (message.status === 'succeeded' ? this.#planOf(updated) : undefined);
      if (approval) {
        this.#parkForApproval(updated.id, approval.id);
        this.#checkBudget();
        return;
      }
    }
    // Ending without an error says nothing about the task itself.
    const planned = this.#ctx.repos.plans.attemptForRun(run.id);
    const incomplete =
      message.status === 'succeeded' &&
      (updated.result?.completed === false || (planned && updated.result?.completed !== true));
    const status = incomplete ? 'failed' : message.status;
    const exit_reason = incomplete
      ? NOT_COMPLETED
      : message.exit_reason && this.#ctx.redactor.redact(message.exit_reason);
    // A real runner may have pushed or run a command before reporting a failure.
    // Keep the failure reason and require reconciliation before a retry or rework.
    const limited = exit_reason === 'usage_limit';
    // A usage limit with a shell locked away published nothing: the work is only local.
    const harmless = untouched || (limited && this.#shellLocked(updated));
    if (status !== 'succeeded' && run.executor !== 'fake' && !harmless)
      this.#recordRunnerEffects(updated);
    this.#store(updated, {
      type: 'status',
      payload: { status, ...(exit_reason ? { reason: exit_reason } : {}) },
    });
    let delay: number | null = null;
    if (status === 'failed' && this.#replayable(updated)) {
      if (message.phase === 'prepare' && !configuration)
        delay = prepareRetryDelay(this.#ctx, updated, this.random);
      else if (limited && message.retry_at && (run.executor === 'fake' || harmless))
        delay =
          retriesBefore(this.#ctx, updated) < PREPARE_RETRIES
            ? Math.max(0, Date.parse(message.retry_at) - Date.now())
            : null;
      else delay = nextRetryDelay(this.#ctx, { ...updated, exit_reason }, this.random);
    }
    if (limited) this.#noteUsageLimit(updated, message.retry_at ?? null, delay !== null);
    const ended = this.#end(updated, status, exit_reason, delay === null);
    if (delay !== null) this.#retryLater(ended, delay);
    this.#checkBudget();
  }

  /** A success that arrives after the run was given up (see `runs/lost.ts`). */
  #adoptLate(
    run: Run,
    message: RunFinishedMessage,
    patch: Pick<Run, 'usage' | 'result' | 'session_ref'>,
  ): boolean {
    if (message.status !== 'succeeded' || patch.result?.completed === false) return false;
    if (this.#ctx.repos.plans.attemptForRun(run.id) && patch.result?.completed !== true)
      return false;
    const markers = lateSuccessMarkers(this.#ctx, run);
    if (!markers) return false;
    atomically(this.#ctx, () => {
      const { cardEvents } = this.#ctx.repos;
      for (const operation_id of markers)
        cardEvents.create({
          card_id: run.card_id,
          actor: 'system',
          type: 'external_confirmed',
          payload: { run_id: run.id, operation_id },
        });
      const recovered = this.#ctx.repos.runs.update(run.id, {
        ...patch,
        status: 'succeeded',
        exit_reason: null,
      })!;
      this.#store(recovered, { type: 'status', payload: { status: 'succeeded' } });
      cardEvents.create({
        card_id: run.card_id,
        actor: 'system',
        type: RUN_RECOVERED,
        payload: { run_id: run.id },
      });
      this.#publish(recovered);
      this.#report(recovered);
      this.#ctx.events.defer(() => this.onRunEnded(recovered));
    });
    this.#checkBudget();
    return true;
  }

  #shellLocked(run: Run): boolean {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    return (
      NO_SHELL_KINDS.includes(card.kind) ||
      this.#ctx.repos.jobs.findByRun(run.id)?.payload.execution_shell_locked === true
    );
  }

  #noteUsageLimit(run: Run, resetAt: string | null, automatic: boolean): void {
    this.#ctx.repos.cardEvents.create({
      card_id: run.card_id,
      actor: 'system',
      type: 'usage_limit',
      payload: { run_id: run.id, reset_at: resetAt, automatic },
    });
    const when = resetAt ? ` Zurückgesetzt wird sie am ${resetAt}.` : '';
    const next = automatic
      ? ' Der nächste Lauf startet danach von selbst.'
      : ' Bitte prüfen, ob schon etwas veröffentlicht wurde, und dann erneut starten.';
    addComment(
      this.#ctx,
      run.card_id,
      { body: `Nutzungsgrenze des Anbieters erreicht.${when}${next}`, kind: 'comment' },
      'system',
    );
  }

  async reconcile(runnerId: string, runningRuns: string[]): Promise<{ cancel: string[] }> {
    for (const run of this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES)) {
      if (run.runner_id !== runnerId) continue;
      if (runningRuns.includes(run.id)) this.#markReconnected(run);
      // A runner that does not know the run any more (restarted) has lost it for good.
      else if (!this.#parked(run)) this.#lose(run);
    }
    const cancel = runningRuns.filter((id) => {
      const run = this.#own(runnerId, id);
      if (!run || isFinalStatus(run.status)) return true;
      if (executionCurrent(this.#ctx, run)) return false;
      this.#trackRunnerStop(run);
      this.#fail(run, 'execution.profile_changed');
      return true;
    });
    return { cancel };
  }

  async runnerSilent(runnerId: string): Promise<void> {
    for (const run of this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES)) {
      if (run.runner_id !== runnerId || this.#parked(run)) continue;
      const lease = this.#ctx.repos.jobs.findByRun(run.id)?.lease_until;
      this.#markDisconnected(run, lease ? Date.parse(lease) - LEASE_MS : Date.now());
    }
  }

  async runnerLost(runnerId: string): Promise<void> {
    for (const run of this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES)) {
      if (run.runner_id === runnerId && !this.#parked(run)) this.#lose(run);
    }
  }

  executionPolicyChanged(projectId: string): void {
    const ctx = this.#ctx;
    for (const run of ctx.repos.runs.listByStatus(OPEN_STATUSES)) {
      if (ctx.repos.cards.get(run.card_id)?.project_id !== projectId || this.#parked(run)) continue;
      this.#trackRunnerStop(run);
      this.#fail(run, 'execution.profile_changed');
      runnerHub(ctx).cancel(run.id);
    }
  }

  stopStaleHandoffs(planId: string): void {
    const { repos } = this.#ctx;
    for (const run of repos.runs.listByStatus(OPEN_STATUSES)) {
      const step = repos.plans.stepForCard(run.card_id);
      const revision = step && repos.plans.revisions.get(step.revision_id);
      if (revision?.plan_id === planId && !runHandoffsCurrent(this.#ctx, run.id)) {
        this.cancel(run.id, 'system');
      }
    }
  }

  /**
   * Periodic care: renews the leases of runs with a connected runner and fails the others once
   * their lease expired. A run that stays `claimed` is not renewed: the assignment got lost.
   */
  #retiredAt = new Map<string, number>();

  sweep(now = Date.now()): void {
    // Giving a run up is expensive and synchronous: the rest waits for the next tick.
    let losses = 0;
    const lose = (run: Run) => {
      if (losses++ < SWEEP_LOSS_LIMIT) this.#lose(run);
    };
    reconcileCosts(this.#ctx, new Date(now));
    const hub = runnerHub(this.#ctx);
    const open = this.#ctx.repos.runs.listByStatus(OPEN_STATUSES);
    for (const run of open) {
      if (!runHandoffsCurrent(this.#ctx, run.id)) {
        this.cancel(run.id, 'system');
        continue;
      }
      if (run.status === 'queued') {
        const strict =
          this.#ctx.repos.jobs.findByRun(run.id)?.payload.strict_cost_required === true;
        if (strict && this.#ctx.repos.plans.attemptForRun(run.id)) {
          const hold = this.#ctx.repos.costs.hold(run.id);
          if (!hold || hold.state === 'void') this.#fail(run, 'costs.reservation_expired');
        }
        continue;
      }
      if (this.#parked(run)) continue;
      const job = this.#ctx.repos.jobs.findByRun(run.id);
      if (run.runner_id && job && !executionCurrent(this.#ctx, run)) {
        this.#trackRunnerStop(run);
        this.#fail(run, 'execution.profile_changed');
        hub.cancel(run.id);
        continue;
      }
      const connected = !!run.runner_id && hub.isConnected(run.runner_id);
      if (run.status !== 'claimed' && connected) {
        this.#lease(run.id, false, now);
      } else if (!job?.lease_until) {
        lose(run);
      } else if (Date.parse(job.lease_until) < now) {
        const lastContact = Date.parse(job.lease_until) - LEASE_MS;
        // Connected but never started: the assignment got lost.
        if (connected || now >= lastContact + graceMs(this.#ctx)) lose(run);
        else this.#markDisconnected(run, lastContact);
      }
    }
    this.#retireWorktrees(now);
    this.#enforceRuntime(now);
    this.#expireParked(now);
    // Picks up work after a new day, a changed budget or a lifted pause.
    hub.wake();
  }

  /** Once an hour every runner learns which of its cards have been done for a day (P2-6). */
  #retireWorktrees(now: number): void {
    const hub = runnerHub(this.#ctx);
    const { repos } = this.#ctx;
    const due = repos.runners
      .list()
      .filter((r) => hub.isConnected(r.id) && now - (this.#retiredAt.get(r.id) ?? 0) >= 3_600_000);
    if (!due.length) return;
    const recent = repos.runs.listStartedSince(new Date(now - 60 * 86_400_000).toISOString());
    for (const runner of due) {
      this.#retiredAt.set(runner.id, now);
      const ids = new Set(recent.filter((r) => r.runner_id === runner.id).map((r) => r.card_id));
      const cards = [...ids].flatMap((id) => {
        const card = repos.cards.get(id);
        if (!card || Date.parse(card.updated_at) > now - 86_400_000) return [];
        const done =
          card.archived ||
          card.pr?.state === 'merged' ||
          repos.columns.get(card.column_id)?.role === 'done';
        const project = done ? repos.projects.get(card.project_id) : undefined;
        return project ? [{ slug: project.slug, number: card.number }] : [];
      });
      if (cards.length) hub.retire(runner.id, cards.slice(0, 1000));
    }
  }

  #issueCost(
    run: Run,
    project: Project,
    hold: ReturnType<typeof reserveCost>,
    hasPlugins: boolean,
  ): boolean {
    const ctx = this.#ctx;
    return ctx.db.transaction(
      (tx) => {
        const repos = createRepositories(tx);
        const current = repos.projects.get(project.id);
        const card = repos.cards.get(run.card_id);
        if (
          !current ||
          current.archived ||
          !card ||
          card.archived ||
          card.project_id !== project.id ||
          repos.settings.getValue('automation_paused') ||
          costBlocked(repos, run.executor) ||
          Boolean(hold) !== Boolean(current.defaults.strict_budget)
        )
          return false;
        if (!hold)
          return (
            card.agent_config.max_cost_usd === undefined ||
            costPreview(repos, card, current, run.executor, run.model).reason !== 'insufficient'
          );
        const fresh = repos.costs.hold(run.id);
        if (hasPlugins || fresh?.state !== 'held') return false;
        const now = new Date();
        const runner = run.runner_id && repos.runners.get(run.runner_id);
        const planned = repos.plans.stepForCard(card.id);
        let costCard = card;
        if (planned) {
          if (!runner) return false;
          try {
            costCard = dispatchPlan(
              { ...ctx, repos },
              card,
              current,
              runner,
              undefined,
              run.id,
            ).costCard;
          } catch (error) {
            if (error instanceof AppError) return false;
            throw error;
          }
        }
        const quote = costPreview(
          repos,
          costCard,
          current,
          run.executor,
          run.model,
          undefined,
          now,
        );
        if (
          quote.price_version_id !== fresh.price_version_id ||
          quote.ceiling_micros !== fresh.ceiling_micros ||
          quote.reason === 'blocked'
        )
          return false;
        for (const balance of [costBalance(repos, now), costBalance(repos, now, current)]) {
          if (
            balance.limit_micros !== null &&
            balance.charged_micros + balance.held_micros > balance.limit_micros
          )
            return false;
        }
        repos.costs.updateHold(fresh, { state: 'issued' });
        return true;
      },
      { behavior: 'immediate' },
    );
  }

  #closeCost(attempt: string) {
    const ctx = this.#ctx;
    ctx.db.transaction(
      (tx) => {
        const repos = createRepositories(tx);
        const hold = repos.costs.hold(attempt);
        if (hold?.state === 'held') recordCost(repos, hold, 'server:unsent', 'void', 0, new Date());
        else if (hold?.state === 'issued') repos.costs.updateHold(hold, { state: 'uncertain' });
      },
      { behavior: 'immediate' },
    );
  }

  #bookFinishCost(run: Run, message: RunFinishedMessage): void {
    const knownTotal = message.usage?.cost_usd;
    if (
      (message.status === 'succeeded' || message.exit_reason === 'budget_exceeded') &&
      knownTotal !== undefined
    ) {
      this.#applyCost(run, 'runner:finished', 'final', knownTotal);
    } else {
      this.#applyCost(run, 'runner:finish-usage', 'usage', knownTotal);
      this.#applyCost(run, 'runner:finished', 'final', undefined);
    }
  }

  #applyCost(run: Run, eventId: string, kind: 'usage' | 'final', usd: number | undefined) {
    const result = updateAttemptCost(this.#ctx, run.id, eventId, kind, usd);
    if (!result) return;
    if (result.warning)
      this.#store(run, { type: 'log', payload: { level: 'warn', message: 'costs.warning' } });
    if (result.incident)
      this.#store(run, { type: 'log', payload: { level: 'error', message: 'costs.incident' } });
    if ((result.incident || result.exhausted) && !isFinalStatus(run.status))
      runnerHub(this.#ctx).cancel(run.id);
  }

  /**
   * Parked runs (HL-5): warns once a day before the deadline and ends a run whose wait ran out.
   * The state is in the database (`updated_at`, the warning event), so a restart keeps it.
   */
  #expireParked(now: number): void {
    const ctx = this.#ctx;
    for (const run of ctx.repos.runs.listByStatus(['needs_input', 'awaiting_approval'])) {
      if (!this.#parked(run)) continue;
      const deadline = parkedDeadline(ctx, run);
      if (deadline === null) continue;
      const card = ctx.repos.cards.get(run.card_id);
      if (!card) continue;
      const notice = (type: 'warning' | 'expired', current: Run) => ({
        type,
        run: current,
        card_ref: cardRef(ctx.repos.projects.get(card.project_id)!, card),
        card_title: card.title,
        path: `/runs/${run.id}`,
      });
      if (now >= deadline) {
        for (const approval of ctx.repos.approvals.listPending()) {
          if (approval.run_id !== run.id) continue;
          const expired = ctx.repos.approvals.update(approval.id, { status: 'expired' })!;
          this.#store(run, {
            type: 'approval',
            payload: { approval_id: expired.id, status: 'expired' },
          });
          announceApproval(ctx, 'expired', expired);
        }
        this.#store(run, {
          type: 'status',
          payload: { status: 'cancelled', reason: PARKED_EXPIRED },
        });
        const ended = this.#end(run, 'cancelled', PARKED_EXPIRED);
        addComment(
          ctx,
          card.id,
          {
            body: `Lauf ${run.attempt} wurde beendet: Es kam keine Antwort oder Entscheidung innerhalb von ${ctx.config.parkedDays} Tagen. Die Karte kann neu gestartet werden.`,
            kind: 'comment',
          },
          'system',
        );
        ctx.repos.auditLog.create({
          actor: 'system',
          action: 'run.parked_expired',
          target: run.id,
          details: { card_id: card.id, was: run.status, parked_days: ctx.config.parkedDays },
        });
        announceParked(ctx, notice('expired', ended));
      } else if (
        now >= deadline - PARKED_WARNING_LEAD_MS &&
        !ctx.repos.runEvents.hasLog(run.id, PARKED_WARNING_MESSAGE)
      ) {
        this.#store(run, {
          type: 'log',
          payload: { level: 'warn', message: PARKED_WARNING_MESSAGE },
        });
        addComment(
          ctx,
          card.id,
          {
            body: `Lauf ${run.attempt} wartet noch auf eine Antwort oder Entscheidung und läuft in etwa einem Tag ab.`,
            kind: 'comment',
          },
          'system',
        );
        announceParked(ctx, notice('warning', run));
      }
    }
  }
  // Events

  events(runId: string, after = -1): RunEventRecord[] {
    return this.#ctx.repos.runEvents.listByRun(runId, after);
  }

  /** Live events of one run, for the SSE stream. */
  subscribe(runId: string, listener: EventListener): () => void {
    let set = this.#listeners.get(runId);
    if (!set) this.#listeners.set(runId, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.#listeners.get(runId) === set) this.#listeners.delete(runId);
    };
  }

  // Internals

  #store(run: Run, event: RunEventData, seq?: number): void {
    const clean = this.#ctx.redactor.redactDeep(event);
    const record = this.#ctx.db.transaction((tx) => {
      const { runEvents } = createRepositories(tx);
      return runEvents.create({
        run_id: run.id,
        seq: seq ?? runEvents.nextSeq(run.id),
        type: clean.type,
        payload: clean.payload as JsonRecord,
      });
    });
    this.#ctx.events.defer(() => {
      for (const listener of this.#listeners.get(run.id) ?? []) listener(record);
    });
  }

  /** `run.updated` on the global stream; the prompt is left out. */
  #publish(run: Run): void {
    const card = this.#ctx.repos.cards.get(run.card_id);
    if (!card) return;
    const project = this.#ctx.repos.projects.get(card.project_id)!;
    this.#ctx.events.publish({
      type: 'run.updated',
      project_id: project.id,
      data: { run: runSummary(run), card_ref: cardRef(project, card) },
    });
  }

  /**
   * The run if it belongs to this runner. With `epoch` (every report that changes something) a
   * report of an outdated assignment is refused as well (HL-2).
   */
  #own(runnerId: string, runId: string, fence?: { epoch?: number | undefined }): Run | undefined {
    const run = this.#ctx.repos.runs.get(runId);
    if (run?.runner_id !== runnerId) return undefined;
    if (fence && isStaleEpoch(run.epoch, fence.epoch)) return undefined;
    return run;
  }

  /** Status reported by a runner while the run works; the end comes with `finished`. */
  #advance(run: Run, to: RunStatus, reason: string | undefined): void {
    if (isFinalStatus(to) || to === 'queued' || to === 'claimed' || to === run.status) return;
    let current = run.status;
    // A skipped report must not get the run stuck.
    for (const step of ['preparing', 'running', to] as const) {
      if (current === to) break;
      if (step !== to && canTransition(current, to)) continue;
      if (canTransition(current, step)) current = step;
    }
    if (current === run.status) return;
    const updated = this.#ctx.repos.runs.update(run.id, {
      status: current,
      started_at: run.started_at ?? new Date().toISOString(),
    })!;
    this.#publish(updated);
    if (current === 'needs_input') this.#question(updated, reason);
    if (current === 'needs_input' || current === 'awaiting_approval') {
      followRun(this.#ctx, run.card_id, run.id, 'waiting');
    } else if (run.status === 'needs_input' || run.status === 'awaiting_approval') {
      followRun(this.#ctx, run.card_id, run.id, 'started');
    }
  }

  /** Puts the agent's question on the card, unless a tool already did. */
  #question(run: Run, reason: string | undefined): void {
    const last = this.#ctx.repos.cardComments
      .listByCard(run.card_id)
      .filter((c) => c.kind === 'question' || c.kind === 'answer')
      .at(-1);
    if (last?.kind === 'question' && last.author === runActor(run.id)) return;
    const message = this.events(run.id)
      .filter((e) => e.type === 'message' && e.payload.role === 'assistant')
      .at(-1);
    const body = reason || (message?.payload.text as string) || 'Der Agent hat eine Rückfrage.';
    addComment(this.#ctx, run.card_id, { body, kind: 'question' }, runActor(run.id));
  }

  /** Moves a run into a final state and drops its job. */
  #end(run: Run, status: RunStatus, exit_reason: string | null, move = true): Run {
    this.#closeCost(run.id);
    let from = run.status;
    // E.g. `finished: succeeded` while the last report was a question.
    if (!canTransition(from, status)) {
      for (const step of ['preparing', 'running'] as const) {
        if (canTransition(from, step)) from = step;
      }
      if (!canTransition(from, status)) status = 'failed';
    }
    const now = new Date().toISOString();
    const updated = this.#ctx.repos.runs.update(run.id, {
      status,
      exit_reason,
      started_at: run.started_at ?? (run.status === 'queued' ? null : now),
      finished_at: now,
    })!;
    this.#close(updated);
    for (const approval of this.#ctx.repos.approvals.listPending()) {
      if (approval.run_id !== run.id) continue;
      this.#ctx.repos.approvals.update(approval.id, { status: 'expired' });
    }
    this.#publish(updated);
    if (move) this.#report(updated);
    // The hub frees the runner's slot after this call returns.
    setImmediate(() => runnerHub(this.#ctx).wake());
    this.#ctx.events.defer(() => this.onRunEnded(updated));
    return updated;
  }

  /** Comment and card movement for the end of a run (PLAN 7.2). */
  #report(run: Run): void {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    const actor = runActor(run.id);
    if (run.status === 'succeeded') {
      if (run.result?.summary) {
        addComment(this.#ctx, card.id, { body: run.result.summary, kind: 'summary' }, actor);
      }
      finishProject(this.#ctx, card);
      const red = run.result?.tests?.passed === false;
      // A rework that follows right away: the card stays where it is.
      if (red && repairTests(this.#ctx, this, card, run)) return;
      if (red) markRed(this.#ctx, card, run, 'tests', testStop(this.#ctx, card, run));
      const needsNoReview = [...CONFIRMED_KINDS, 'new_project'].includes(card.kind);
      let movement: Movement =
        run.result?.pr_url || !needsNoReview ? 'pr_opened' : ('done' as const);
      if (movement === 'done' && this.#planRefused(run.id)) movement = 'waiting';
      if (
        movement === 'done' &&
        CONFIRMED_KINDS.includes(card.kind) &&
        run.result?.completed !== true
      ) {
        movement = 'waiting';
        addComment(
          this.#ctx,
          card.id,
          {
            body: `Lauf ${run.attempt}: Der Agent hat nicht bestätigt, dass die Aufgabe erledigt ist. Bitte prüfen.`,
            kind: 'comment',
          },
          'system',
        );
      }
      followRun(this.#ctx, card.id, run.id, movement);
      deliverReview(this.#ctx, this, card, run);
      checkCriteria(this.#ctx, card, run);
      deliverSuggestion(this.#ctx, card, run);
      if (card.kind === 'code' && card.agent_config.review_after_success && !card.archived) {
        try {
          this.#requestReview(card, run);
        } catch {
          addComment(
            this.#ctx,
            card.id,
            {
              kind: 'comment',
              body: 'Automatische Prüfung konnte nicht gestartet werden. Bitte die Projektspalten und Laufgrenzen prüfen.',
            },
            'system',
          );
        }
      }
    } else if (run.exit_reason === NOT_COMPLETED) {
      if (run.result?.summary) {
        addComment(this.#ctx, card.id, { body: run.result.summary, kind: 'summary' }, actor);
      }
      const missing = run.result?.missing ?? 'Der Agent hat nicht angegeben, was fehlt.';
      addComment(
        this.#ctx,
        card.id,
        { body: `Lauf ${run.attempt}: Aufgabe nicht erledigt.\n\n${missing}`, kind: 'comment' },
        'system',
      );
      // A refused plan is no failure (PLAN 6.6); without a column for failures the owner is asked.
      const waits = this.#planRefused(run.id) || !hasColumnFor(this.#ctx, card.id, 'failed');
      followRun(this.#ctx, card.id, run.id, waits ? 'waiting' : 'failed');
    } else if (run.status === 'failed' || run.status === 'timed_out') {
      const why =
        run.status === 'timed_out'
          ? 'Zeitlimit erreicht'
          : (CONFIG_TEXT[run.exit_reason ?? ''] ?? run.exit_reason ?? 'unbekannt');
      addComment(
        this.#ctx,
        card.id,
        { body: `Lauf ${run.attempt} ist fehlgeschlagen: ${why}`, kind: 'comment' },
        'system',
      );
      followRun(this.#ctx, card.id, run.id, 'failed');
    }
  }

  #requestReview(card: Card, run: Run) {
    const ctx = this.#ctx;
    const project = ctx.repos.projects.get(card.project_id)!;
    if (project.archived) return;
    const ref = cardRef(project, card);
    const target = ctx.repos.columns
      .listByProject(project.id)
      .find((c) => c.role === 'backlog' && c.trigger?.on_enter !== 'start_run');
    if (!target) throw new Error('No backlog');
    const { review_after_success, model, ...settings } = card.agent_config;
    const executor = review_after_success === 'same' ? run.executor : review_after_success;
    if (!executor || !RESTRICTABLE.includes(executor)) {
      addComment(
        ctx,
        card.id,
        {
          kind: 'comment',
          body: 'Für die automatische Prüfung bitte einen Ausführer mit eingeschränkten Werkzeugen wählen.',
        },
        'system',
      );
      return;
    }
    const code = runRepo(ctx, card) ? reviewRequest(run, executor) : null;
    const report = createCard(
      ctx,
      project,
      {
        title: ('Review · ' + card.title).slice(0, 300),
        kind: 'research',
        column_id: target.id,
        labels: [ref, 'Review'],
        body: [
          code?.text ??
            'Prüfe den Ergebnisbericht zu ' +
              ref +
              ' anhand der Aufgabe. Den Code kannst du nicht einsehen: Nenne fehlende Nachweise und offene Punkte und stelle das klar.',
          card.body,
          card.acceptance,
          run.result?.summary,
          run.result?.pr_url,
          run.branch,
        ]
          .filter(Boolean)
          .join('\n\n'),
        ...(code && { fields: code.fields }),
        agent_config: {
          ...settings,
          model: executor === run.executor && model ? model : 'auto',
          tools: [],
          profile: 'reviewer',
          executor,
        },
      },
      'system',
    );
    ctx.repos.cardEvents.create({
      card_id: report.id,
      actor: 'system',
      type: REVIEW_OF,
      payload: { card_id: card.id, run_id: run.id },
    });
    addComment(ctx, card.id, { kind: 'comment', body: 'Prüfauftrag: ' + report.ref }, 'system');
    this.enqueue(report.id, { actor: 'system' });
  }

  /** The last plan of the run was not approved, so its action did not happen (PLAN 6.6). */
  #planRefused(runId: string): boolean {
    // The decision usually belongs to the run this one continues (AP 3.1).
    const plan = approvalsOfChain(this.#ctx, this.get(runId))
      .filter((a) => a.kind === 'plan')
      .sort((a, b) => a.id.localeCompare(b.id))
      .at(-1);
    return plan !== undefined && plan.status !== 'approved';
  }

  /** The agent is gone: its job (and with it the run token) and its locks are dropped. */
  #close(run: Run): void {
    const job = this.#ctx.repos.jobs.findByRun(run.id);
    if (job) this.#ctx.repos.jobs.delete(job.id);
    this.#ctx.events.defer(() => {
      resourceLocks(this.#ctx).releaseRun(run);
      pluginHost(this.#ctx).close(run.id);
    });
  }

  /** The statuses since the last `ask_user` of a run, `null` if it never asked. */
  #sinceAsked(runId: string): JsonRecord[] | null {
    const statuses = this.events(runId).flatMap((e) => (e.type === 'status' ? [e.payload] : []));
    const at = statuses.findLastIndex((payload) => payload.reason === ASKED);
    return at < 0 ? null : statuses.slice(at + 1);
  }

  /** Asked, and the agent has not gone on working since. */
  #openQuestion(runId: string): boolean {
    return this.#sinceAsked(runId)?.every((payload) => payload.status !== 'running') ?? false;
  }

  /**
   * A visible run (AP 5.1) stays open after the question and reports `needs_input` itself; it
   * takes the answer as input. A headless agent ends instead.
   */
  #waitsForInput(runId: string): boolean {
    return this.#sinceAsked(runId)?.some((payload) => payload.status === 'needs_input') ?? false;
  }

  /**
   * Waiting for an answer or a decision with no agent running: needs no runner and counts against
   * no limit.
   */
  #parked(run: Run): boolean {
    return (
      (run.status === 'needs_input' || run.status === 'awaiting_approval') &&
      !this.#ctx.repos.jobs.findByRun(run.id)
    );
  }

  /**
   * Level `plan`: a run that ends without having asked (and without an approved plan) hands in its
   * last message as the plan, so nothing counts as done that nobody approved.
   */
  #planOf(run: Run): Approval | undefined {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    const phase = newProjectPhase(this.#ctx, card);
    if (phase === 'plan') {
      const text = run.result?.summary || 'Der Agent hat keinen Plan formuliert.';
      return this.requestApproval(run.id, { kind: 'create_repo', title: '', text, request: {} });
    }
    if (phase) return undefined;
    if (this.levelOf(run) !== 'plan' || planApproved(this.#ctx, run)) return undefined;
    const text = run.result?.summary || 'Der Agent hat keinen Plan formuliert.';
    return this.requestApproval(run.id, {
      kind: 'plan',
      title: 'Plan',
      text,
      request: { preview: 'plan', text, hash: callHash('werkbank', 'plan', { text }) },
    });
  }

  /** The agent is gone: the run waits for the decision, or goes on if it is there already. */
  #parkForApproval(runId: string, approvalId: string): void {
    // A status report may have come after the request.
    this.#advance(this.get(runId), 'awaiting_approval', undefined);
    const run = this.get(runId);
    this.#close(run);
    this.#publish(run);
    const approval = this.#ctx.repos.approvals.get(approvalId)!;
    if (approval.status === 'approved' || approval.status === 'rejected') {
      continueOrReopen(
        this.#ctx,
        () => this.#decide(run, approval, approval.decided_by as Actor),
        (error) => reopenApproval(this.#ctx, this.get(run.id), approval, error),
      );
    } else {
      setImmediate(() => runnerHub(this.#ctx).wake());
    }
  }

  /** A rejection without a note ends the run; everything else goes back to the agent. */
  #decide(run: Run, approval: Approval, actor: Actor): void {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    if (
      approval.kind === 'create_repo' &&
      approval.status === 'approved' &&
      newProjectPhase(this.#ctx, card) === 'plan'
    ) {
      this.#ctx.events.defer(() => void this.#createProject(run, approval, actor));
      return;
    }
    if (approval.status !== 'rejected' || approval.note) {
      this.#continueAfter(run, approval, actor);
      return;
    }
    this.#store(run, { type: 'status', payload: { status: 'cancelled', reason: 'rejected' } });
    this.#end(run, 'cancelled', 'rejected', false);
    addComment(this.#ctx, run.card_id, { body: 'Freigabe abgelehnt.', kind: 'comment' }, actor);
    // A refused action or research just waits for its owner (PLAN 6.6); nothing is broken.
    const refusedPlan = approval.kind === 'plan' && ['action', 'research'].includes(card.kind);
    followRun(this.#ctx, run.card_id, run.id, refusedPlan ? 'waiting' : 'failed');
  }

  /**
   * The approved repository is created before the run that fills it is queued. The planning run
   * stays parked meanwhile, so nothing else starts for the card.
   */
  async #createProject(run: Run, approval: Approval, actor: Actor): Promise<void> {
    if (this.#creating.has(run.id)) return;
    try {
      assertRunKnowledgeCurrent(this.#ctx, run.id);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      this.#fail(run, error.code);
      return;
    }
    this.#creating.add(run.id);
    try {
      await createProject(this.#ctx, approval, actor);
      if (!isFinalStatus(this.get(run.id).status)) {
        atomically(this.#ctx, () => this.#continueAfter(this.get(run.id), approval, actor));
      }
    } catch (error) {
      const reason = this.#ctx.redactor.redact((error as Error).message);
      this.log('Neues Projekt fehlgeschlagen', error);
      if (!isFinalStatus(this.get(run.id).status)) {
        this.#fail(this.get(run.id), `Repository nicht angelegt: ${reason}`);
      }
    } finally {
      this.#creating.delete(run.id);
    }
  }

  /** After a restart: creations that were approved but not finished. */
  resumeNewProjects(): void {
    for (const run of this.#ctx.repos.runs.listByStatus(['awaiting_approval'])) {
      if (!this.#parked(run)) continue;
      const approval = approvalsOfRun(this.#ctx, run.id).findLast(
        (a) => a.kind === 'create_repo' && a.status === 'approved',
      );
      if (!approval) continue;
      continueOrReopen(
        this.#ctx,
        () => this.#decide(run, approval, approval.decided_by as Actor),
        (error) => reopenApproval(this.#ctx, this.get(run.id), approval, error),
      );
    }
  }

  #continueAfter(run: Run, approval: Approval, actor: Actor): Run {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    assertRunKnowledgeCurrent(this.#ctx, run.id, card);
    if (card.archived || this.#ctx.repos.projects.get(card.project_id)!.archived) {
      throw new AppError(409, 'board.card_archived', 'Die Karte ist archiviert.');
    }
    const level = approval.request.level as ApprovalLevel | undefined;
    this.#store(run, { type: 'status', payload: { status: 'succeeded', reason: DECIDED } });
    const ended = this.#end(run, 'succeeded', DECIDED, false);
    if (approval.note && actor !== 'system') {
      addComment(this.#ctx, run.card_id, { body: approval.note, kind: 'comment' }, actor);
    }
    return this.enqueue(run.card_id, {
      actor: 'system',
      parent: ended,
      approval,
      ...(level ? { level } : {}),
    });
  }

  /** Question and answer of a run, as far as there are any. */
  #dialog(run: Run): { question: string; answer: string | null; answerId: string | null } {
    const comments = this.#ctx.repos.cardComments.listByCard(run.card_id);
    const at = comments.findLastIndex(
      (c) => c.kind === 'question' && c.author === runActor(run.id),
    );
    const voided = voidedAnswers(this.#ctx, run.card_id);
    const answer = comments.slice(at + 1).find((c) => c.kind === 'answer' && !voided.has(c.id));
    return {
      question: comments[at]?.body ?? '',
      answer: answer?.body ?? null,
      answerId: answer?.id ?? null,
    };
  }

  #answerQuestion(run: Run, text: string, actor: Actor): Run {
    if (this.#dialog(run).answer !== null) {
      throw new AppError(409, 'runs.not_waiting', 'Der Lauf wartet nicht auf eine Antwort.');
    }
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    if (card.archived || this.#ctx.repos.projects.get(card.project_id)!.archived) {
      throw new AppError(409, 'board.card_archived', 'Die Karte ist archiviert.');
    }
    const typed = this.#waitsForInput(run.id);
    if (typed && !runnerHub(this.#ctx).input(run.id, text)) {
      throw new AppError(409, 'runs.runner_offline', 'Der Runner ist gerade nicht verbunden.');
    }
    // A terminal reports the typed answer itself.
    if (!typed) this.#store(run, { type: 'message', payload: { role: 'user', text } });
    addComment(this.#ctx, run.card_id, { body: text, kind: 'answer' }, actor);
    // Still ending its turn: `finished` or its `needs_input` picks the answer up.
    if (this.#parked(run)) this.#continue(run);
    return this.get(run.id);
  }

  /** The asking agent has ended its turn. */
  #park(run: Run): void {
    this.#close(run);
    this.#publish(run);
    const { answerId } = this.#dialog(run);
    if (answerId === null) {
      setImmediate(() => runnerHub(this.#ctx).wake());
      return;
    }
    // The answer arrived before the end of the turn: nobody waits for this result.
    continueOrReopen(
      this.#ctx,
      () => this.#continue(run),
      (error) => reopenQuestion(this.#ctx, this.get(run.id), answerId, error),
    );
  }

  /** Ends the asking run and queues the one that gets the answer. */
  #continue(run: Run): void {
    const { question, answer } = this.#dialog(run);
    this.#store(run, { type: 'status', payload: { status: 'succeeded', reason: ANSWERED } });
    const ended = this.#end(run, 'succeeded', ANSWERED, false);
    this.enqueue(run.card_id, {
      actor: 'system',
      parent: ended,
      answer: { question, answer: answer! },
    });
  }

  #fail(run: Run, reason: string): void {
    this.#store(run, { type: 'status', payload: { status: 'failed', reason } });
    this.#end(run, 'failed', reason);
  }

  /** Preserve a pending stop across server restarts and runner disconnects. */
  #trackRunnerStop(run: Run): void {
    if (run.executor !== 'fake' && run.runner_id && !this.#parked(run)) {
      this.#recordRunnerEffects(run, true);
    }
  }

  #recordRunnerEffects(run: Run, awaitingReceipt = false): void {
    this.#ctx.repos.cardEvents.create({
      card_id: run.card_id,
      actor: 'system',
      type: 'external_started',
      payload: {
        run_id: run.id,
        tool: 'runner.shell-or-git',
        fingerprint: lossFingerprint(run.id),
        ...(awaitingReceipt && { awaiting_receipt: true }),
      },
    });
  }

  /**
   * Whether a run that ends without a final receipt may have had an effect outside this server.
   * Git pushes, setup scripts and shell actions do not pass through the plugin gateway; only the
   * built-in synthetic executor is known to have no provider side effects. Records the marker that
   * asks for reconciliation.
   */
  #markUncertain(run: Run): boolean {
    const hold = this.#ctx.repos.costs.hold(run.id);
    const uncertain =
      run.executor !== 'fake' || hold?.state === 'issued' || hold?.state === 'uncertain';
    if (
      uncertain &&
      !this.#ctx.repos.cardEvents
        .listByCard(run.card_id)
        .some(
          (event) =>
            event.type === 'external_started' &&
            event.payload.run_id === run.id &&
            event.payload.tool === 'runner.shell-or-git',
        )
    ) {
      this.#recordRunnerEffects(run);
    }
    return uncertain;
  }

  /**
   * Whether an automatic restart is safe: never when an external service may have been changed.
   * Also covers older runners that consumed an approval without sending a receipt.
   */
  #replayable(run: Run): boolean {
    const history = this.#ctx.repos.cardEvents.listByCard(run.card_id);
    return (
      unresolved(history).length === 0 &&
      !history.some((e) => e.type === 'external_started' && e.payload.run_id === run.id) &&
      !approvalsOfChain(this.#ctx, run).some((a) => a.request.used_at)
    );
  }

  /**
   * Shutdown of the server (HO-2): runs of the given (embedded) runners end with this process.
   * A run that is safe to replay is closed as `cancelled` with `interrupted_by_shutdown` and
   * queued again as a continuation, which counts neither as a new attempt nor against the daily
   * limit. Every other one ends as `external_unknown` and waits for a person to check. Runs that
   * wait for a person stay as they are.
   */
  interruptForShutdown(runnerIds: string[]): number {
    let count = 0;
    for (const run of this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES)) {
      if (!run.runner_id || !runnerIds.includes(run.runner_id) || this.#parked(run)) continue;
      count++;
      if (this.#markUncertain(run) || !this.#replayable(run)) {
        this.#fail(run, 'external_unknown');
        continue;
      }
      this.#store(run, {
        type: 'status',
        payload: { status: 'cancelled', reason: 'interrupted_by_shutdown' },
      });
      const ended = this.#end(run, 'cancelled', INTERRUPTED_BY_SHUTDOWN, false);
      try {
        this.enqueue(ended.card_id, { actor: 'system', parent: ended, requeue: true });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        this.#report(ended);
      }
    }
    return count;
  }

  /** The first 90 s without a runner: only a notice, the run stays and the card stays locked. */
  #markDisconnected(run: Run, lastContact: number): void {
    if (isConnectionLost(this.#ctx, run)) return;
    const grace_until = new Date(lastContact + graceMs(this.#ctx)).toISOString();
    this.#ctx.repos.cardEvents.create({
      card_id: run.card_id,
      actor: 'system',
      type: CONNECTION_LOST,
      payload: { run_id: run.id, runner_id: run.runner_id, grace_until },
    });
    this.#store(run, {
      type: 'log',
      payload: { level: 'warn', message: `Verbindung verloren. Warten bis ${grace_until}.` },
    });
    this.#publish(run);
  }

  #markReconnected(run: Run): void {
    if (!isConnectionLost(this.#ctx, run)) return;
    this.#ctx.repos.cardEvents.create({
      card_id: run.card_id,
      actor: 'system',
      type: CONNECTION_RESTORED,
      payload: { run_id: run.id },
    });
    this.#store(run, {
      type: 'log',
      payload: { level: 'info', message: 'Verbindung wieder da.' },
    });
    this.#publish(run);
  }

  /** `runner_lost`: the run is given up; retries only when the outcome is safe to replay. */
  #lose(lost: Run): void {
    if (isFinalStatus(lost.status)) return;
    // The epoch is only raised once something follows the run (`enqueue`): until then a success
    // of the same assignment still counts, afterwards everything of it is stale (HL-2).
    const run = lost;
    const pending = unresolved(this.#ctx.repos.cardEvents.listByCard(run.card_id)).length > 0;
    const uncertain = this.#markUncertain(run);
    const reason = uncertain || pending ? 'external_unknown' : 'runner_lost';
    const delay =
      reason === 'runner_lost' && this.#replayable(run)
        ? nextRetryDelay(this.#ctx, { ...run, exit_reason: reason }, this.random)
        : null;
    this.#ctx.repos.cardEvents.create({
      card_id: run.card_id,
      actor: 'system',
      type: RUN_LOST,
      payload: { run_id: run.id, runner_id: run.runner_id, reason, epoch: run.epoch ?? 0 },
    });
    this.#store(run, { type: 'status', payload: { status: 'failed', reason } });
    const failed = this.#end(run, 'failed', reason, delay === null);
    if (delay !== null) this.#retryLater(failed, delay);
  }

  /**
   * Queues a transiently failed run again, to start after `delayMs` (HL-7). The daily limit of
   * the card still applies; if the card cannot take a new run, the failure is reported as usual.
   */
  #retryLater(failed: Run, delayMs: number): void {
    const notBefore = new Date(Date.now() + delayMs).toISOString();
    try {
      this.enqueue(failed.card_id, {
        actor: 'system',
        parent: failed,
        notBefore,
        // A repeat of a failed start is no new attempt of the card.
        automaticRetry: ['prepare_failed', 'usage_limit'].includes(failed.exit_reason ?? ''),
      });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      this.#report(failed);
    }
  }

  #lease(runId: string, claimed = false, now = Date.now()): void {
    const job = this.#ctx.repos.jobs.findByRun(runId);
    if (!job) return;
    this.#ctx.repos.jobs.update(job.id, {
      lease_until: new Date(now + LEASE_MS).toISOString(),
      ...(claimed ? { attempts: job.attempts + 1 } : {}),
    });
  }

  /** Snapshot dispatch constraints once per workspace request. Return no project names,
   * cost figures or runner identifiers to members of the project. */
  queueReasons(projects: ReadonlyMap<string, Project>) {
    const { repos } = this.#ctx;
    const queued = repos.runs.listByStatus(['queued']);
    const reasons = new Map<string, NonNullable<WorkCard['queueReason']>>();
    if (!queued.length) return reasons;
    const state = automationState(this.#ctx);
    const active = repos.runs.listByStatus(ACTIVE_STATUSES).filter((r) => !this.#parked(r));
    const perProject = new Map<string, number>();
    for (const run of active) {
      const id = repos.cards.get(run.card_id)?.project_id;
      if (id) perProject.set(id, (perProject.get(id) ?? 0) + 1);
    }
    const runners = repos.runners.list().filter((r) => r.status !== 'offline');
    for (const run of queued) {
      const card = repos.cards.get(run.card_id);
      const project = card && projects.get(card.project_id);
      if (!card || card.archived || !project) continue;
      if (state.paused) reasons.set(card.id, 'paused');
      else if (state.budget_exhausted) reasons.set(card.id, 'budget');
      else {
        const hosts = runners.filter((r) => this.#matches(r, run, card, project));
        if (!hosts.length) reasons.set(card.id, 'offline');
        else if (projectBudgetSpent(this.#ctx, project)) reasons.set(card.id, 'project_budget');
        else if (
          !hosts.some((r) => r.status === 'online') ||
          active.length >= state.max_parallel ||
          (perProject.get(project.id) ?? 0) >= (project.defaults.max_parallel_runs ?? 1) ||
          repos.runs.listByCard(card.id).some((r) => runnerHub(this.#ctx).hasAssignedRun(r.id))
        )
          reasons.set(card.id, 'busy');
      }
    }
    return reasons;
  }

  /** Dry check for a manual code run. Queueing remains possible while runners are offline. */
  codeCapacity(card: Card) {
    const project = this.#ctx.repos.projects.get(card.project_id)!;
    const executor =
      this.openRun(card.id)?.executor ??
      card.agent_config.executor ??
      project.defaults.executor ??
      this.#fallback(null, card);
    const matching = this.#ctx.repos.runners
      .list()
      .filter((r) => this.#matches(r, { executor }, card, project));
    const status = matching.some((r) => r.status === 'online')
      ? 'online'
      : matching.some((r) => r.status === 'busy')
        ? 'busy'
        : 'offline';
    // Evaluate the candidate with the same project token, labels and executor restrictions
    // as dispatch. An explicit assignment replaces just the runner id.
    const eligible = this.#ctx.repos.runners
      .list()
      .filter((r) =>
        this.#matches(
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

  #modelChoice(
    ctx: AppContext,
    card: Card,
    project: Project,
    executor: string,
    model: string | null,
    prompt: string,
    units?: Parameters<typeof costPreview>[5],
  ): ModelChoice {
    const runners = ctx.repos.runners.list();
    const hosts = runners.filter((runner) => this.#matches(runner, { executor }, card, project));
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

  #matches(
    runner: Runner,
    run: Pick<Run, 'executor'> & { id?: string },
    card: Card,
    project: Project,
  ): boolean {
    const profile = executionProfileOf(project.defaults);
    if (!profile || profile === 'isolated') return false;
    const noShell = profile === 'no_shell';
    if (!runnerAuthorized(this.#ctx, runner, project, noShell)) return false;
    if (runner.kind === 'remote' && runner.token_id) {
      const token = this.#ctx.repos.apiTokens.get(runner.token_id);
      if (token && isWorkerToken(token)) {
        // A one-time worker only gets work of its project, and the one run it was issued for (HW-1).
        const bound = workerRunId(token);
        if (!token.project_id || (bound && bound !== run.id)) return false;
      } else if (runner.capabilities.labels.includes(WORKER_LABEL)) {
        return false;
      }
    }
    if (
      noShell &&
      (!RESTRICTABLE.includes(run.executor) || !supportsNoShell(runner, run.executor))
    ) {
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
        : (project.defaults.runner ?? this.#ctx.repos.settings.getValue('default_runner')));
    // A selector with labels overrides the project's and workspace's default runner.
    if (wanted && (selector?.runner_id || !selector?.labels?.length)) {
      if (wanted !== runner.id && wanted !== runner.name) return false;
    }
    return !selector?.labels?.some((label) => !runner.capabilities.labels.includes(label));
  }

  /** Kept for the first call, and in the job to rebuild it after a restart of the server. */
  #preparePlugins(runId: string, config: GatewayConfig): void {
    const job = this.#ctx.repos.jobs.findByRun(runId)!;
    this.#ctx.repos.jobs.update(job.id, {
      payload: { ...job.payload, plugin_tools: config.tools },
    });
    pluginHost(this.#ctx).prepare(runId, config);
  }

  /** The gateway configuration of a working run as `claim` made it. */
  pluginConfig(run: Run): GatewayConfig | null {
    const payload = this.#ctx.repos.jobs.findByRun(run.id)?.payload;
    const tools = payload?.plugin_tools;
    if (!Array.isArray(tools)) return null;
    if (!executionCurrent(this.#ctx, run)) return null;
    const plugins = this.#plugins(run, run.card_id, tools as string[], this.levelOf(run));
    return plugins.secretive && payload?.execution_shell_locked !== true ? null : plugins.config;
  }

  /** The tools the card releases; a card of a plugin's kind without its own list gets the kind's. */
  #pluginTools(card: Card): string[] {
    const defaults = () =>
      pluginService(this.#ctx)
        .list()
        .flatMap((view) => (view.enabled ? (view.description?.card_kinds ?? []) : []))
        .find((kind) => kind.id === card.custom_kind)?.default_tools;
    return card.agent_config.tools ?? (card.custom_kind ? defaults() : undefined) ?? [];
  }

  /** Plugin tools released for the card, behind the gateway (AP 3.2). */
  #plugins(run: Run, cardId: string, tools: string[], level: ApprovalLevel): RunPlugins {
    return pluginRuntime(this.#ctx).forRun({
      runId: run.id,
      cardId,
      tools,
      approvalLevel: level,
    });
  }

  async #secrets(
    run: Run,
    repo: ReturnType<typeof runRepo>,
    runner: Runner,
    noShell: boolean,
  ): Promise<Record<string, string>> {
    const ctx = this.#ctx;
    const secrets: Record<string, string> = {};
    const actor = runActor(run.id);
    const projectId = ctx.repos.cards.get(run.card_id)!.project_id;
    const token = runner.token_id ? ctx.repos.apiTokens.get(runner.token_id) : undefined;
    const caller: KeyCaller = {
      runnerKind: runner.kind,
      tokenProjectId: token?.project_id ?? null,
      projectId,
    };
    // Only the secret this run needs is handed over, and each hand-over is audited (HW-3).
    const release = (connectionId: string) => {
      recordRelease(ctx, actor, run.id, connectionId, runner.id);
    };
    const appConnection =
      repo?.provider === 'github' && repo.connection_id && isGithubApp(ctx, repo.connection_id)
        ? repo.connection_id
        : undefined;
    // A connection limited to projects (HW-3) is not handed to a runner outside its reach.
    const appAllowed =
      !!appConnection &&
      mayRelease(
        readKeyScope(ctx.repos.connections.get(appConnection)?.config ?? {}),
        caller,
        () => true,
      );
    if (repo && appConnection && appAllowed) {
      if (runner.kind === 'cloud')
        throw new AppError(
          409,
          'github-app.runner',
          'Wähle für dieses Repository einen eingebetteten oder gekoppelten Runner.',
        );
      secrets.RUNLANE_GIT_TOKEN = await githubAppToken(
        ctx,
        appConnection,
        repo,
        { actor, purpose: 'git.fetch' },
        'fetch',
      );
      if (!noShell) {
        secrets.RUNLANE_GIT_GRANT = issueGitGrant(ctx, run.id, repo);
        secrets.RUNLANE_GIT_GRANT_PATH = RUNNER_GIT_PATH;
      }
      release(appConnection);
    } else if (repo && !appConnection) {
      // A legacy HTTPS token has write access. Reserve it for the trusted publishing path.
      if (noShell && repo.provider !== 'local') {
        throw new AppError(
          422,
          'execution.repository_credentials',
          'Dieses Repository braucht einen lesenden GitHub-App-Zugang für Läufe ohne Shell.',
        );
      }
      Object.assign(secrets, gitService(ctx).runSecrets(repo, run.id, caller, release));
    }
    const read = (id: string, purpose: string) => {
      const value = this.#ctx.connections.getSecret(id, { actor, purpose });
      release(id);
      return value;
    };
    const anthropic = ['claude-code', 'agent-sdk'].includes(run.executor)
      ? this.#providerKey('anthropic', caller)
      : undefined;
    if (anthropic) secrets.ANTHROPIC_API_KEY = read(anthropic, 'agent.run');
    // https://learn.chatgpt.com/docs/non-interactive-mode — only for codex exec.
    if (run.executor === 'codex-cli') {
      const key = this.#providerKey('openai', caller);
      if (key) secrets.CODEX_API_KEY = read(key, 'agent.run');
    }
    return secrets;
  }

  /**
   * The provider connection for a run. By default only the embedded runner gets an Anthropic key:
   * a runner on someone's own machine uses its own login, and a key would silently switch it to
   * API billing. `config.use_for_runs` of the connection: `all` (every runner, a deliberate
   * choice), `none`, or `projects` (listed projects; project-bound runners only), see `key-scope.ts`.
   */
  #providerKey(provider: 'anthropic' | 'openai', caller: KeyCaller): string | undefined {
    const usable = this.#ctx.connections
      .list(provider)
      .filter((c) => c.secret_hint !== null && c.status !== 'error')
      // Existing OpenAI connections must never switch a runner to paid API usage implicitly.
      .filter((c) =>
        mayRelease(readKeyScope(c.config), caller, (kind) =>
          provider === 'openai' ? false : kind === 'embedded',
        ),
      );
    return (usable.find((c) => c.status === 'ok') ?? usable[0])?.id;
  }

  #prompt(
    card: Card,
    project: Project,
    level: ApprovalLevel,
    parent: Run | null,
    knowledge: KnowledgeVersion[],
    feedback?: string,
    answer?: EnqueueOptions['answer'],
    approval?: Approval,
  ): string {
    const newProject = newProjectPrompt(this.#ctx, card);
    if (approval?.kind === 'create_repo' && newProject?.phase === 'code') approval = undefined;
    const profile = card.agent_config.profile;
    const instructions = {
      developer:
        'Implementiere die Aufgabe in kleinen, nachvollziehbaren Schritten und prüfe das Ergebnis.',
      reviewer:
        'Erstelle einen Prüfbericht. Ordne konkrete Befunde nach Auswirkung und nenne Belege. Ändere keine Dateien.',
      designer:
        'Prüfe Informationshierarchie, Bedienbarkeit, Kontrast, Tastatursteuerung und mobile Darstellung.',
      tester:
        'Prüfe den Normalfall, Fehlerfälle und Randfälle. Dokumentiere reproduzierbare Ergebnisse und Testlücken.',
      planner:
        'Plane die Aufgabe und dokumentiere Abhängigkeiten und Abnahmekriterien. Ändere und veröffentliche keine Dateien.',
    };
    const continued = !!parent && CONTINUED.includes(parent.exit_reason ?? '');
    const retried =
      parent && !answer && !approval && ['failed', 'cancelled', 'timed_out'].includes(parent.status)
        ? parent
        : null;
    return this.#ctx.redactor.redact(
      buildPrompt({
        ref: cardRef(project, card),
        knowledge,
        card: profile ? { ...card, body: instructions[profile] + '\n\n' + card.body } : card,
        project: newProject ? { ...project, defaults: {}, rules: '' } : project,
        repo: this.#repo(card),
        ...(newProject ? { newProject } : {}),
        // Actions and research without a repository (PLAN 6.6).
        ...(newProject || this.#repo(card) || card.kind === 'code'
          ? {}
          : {
              action: {
                // A run that continues after the approved plan only carries it out.
                planRequired: level !== 'none' && !(continued && planApproved(this.#ctx, parent!)),
                web: level !== 'every_step' && builtinToolsFor(card, project).length > 0,
              },
            }),
        comments: this.#ctx.repos.cardComments.listByCard(card.id),
        ...(retried ? { previousAttempt: this.#previousAttempt(retried) } : {}),
        ...(answer ? { answer } : {}),
        ...(approval && approval.status !== 'pending'
          ? {
              approval: {
                id: approval.id,
                status: approval.status,
                title: String(approval.request.title ?? approval.kind),
                note: approval.note,
                tool: typeof approval.request.tool === 'string' ? approval.request.tool : null,
                text: typeof approval.request.text === 'string' ? approval.request.text : '',
              },
            }
          : {}),
        planPhase:
          !newProject && level === 'plan' && !(continued && planApproved(this.#ctx, parent!)),
        ...(feedback === undefined
          ? {}
          : { rework: { feedback, previousSummary: parent?.result?.summary ?? null } }),
      }),
    );
  }

  #previousAttempt(run: Run) {
    const error = this.events(run.id)
      .filter((e) => e.type === 'log' && e.payload.level === 'error')
      .at(-1);
    return {
      reason: run.exit_reason,
      summary: run.result?.summary ?? null,
      files: run.result?.files_changed ?? [],
      tests: run.result?.tests ?? null,
      error: typeof error?.payload.message === 'string' ? error.payload.message : null,
    };
  }

  /** Actions never work in a repository, so they get neither branch nor pull request (PLAN 6.6). */
  /** `null`: the run works without a repository (PLAN 6.6, plan phase of a new project). */
  #repo(card: Card): ReturnType<typeof runRepo> {
    return card.kind === 'action' ? null : runRepo(this.#ctx, card);
  }

  /**
   * A follow-up run stays with the executor of its parent. A new run without a repository goes to
   * `agent-sdk` if the server can run it, that is with an API key (D-08).
   */
  #fallback(parent: Run | null, card: Card): string {
    if (parent) return parent.executor;
    const sdk =
      (card.kind === 'action' || card.kind === 'research') &&
      !this.#repo(card) &&
      this.#providerKey('anthropic', {
        runnerKind: 'embedded',
        tokenProjectId: null,
        projectId: card.project_id,
      }) !== undefined &&
      this.#ctx.repos.runners
        .list()
        .some((r) => r.kind === 'embedded' && r.capabilities.executors.includes('agent-sdk'));
    return sdk ? 'agent-sdk' : 'claude-code';
  }

  /**
   * Stops a running run whose usage exceeds the run, project or daily limits (HL-4): the run ends
   * as `failed` with the limit as reason, the card gets the event and the runner gets `cancel`.
   */
  #enforceLimits(run: Run): void {
    if (isFinalStatus(run.status) || this.#parked(run)) return;
    const card = this.#ctx.repos.cards.get(run.card_id);
    const project = card && this.#ctx.repos.projects.get(card.project_id);
    if (!card || !project) return;
    const hit = exceededLimit(
      this.#ctx,
      run,
      card,
      project,
      spentToday(this.#ctx),
      spentTodayInProject(this.#ctx, project.id),
    );
    if (!hit) return;
    this.#trackRunnerStop(run);
    this.#store(run, { type: 'log', payload: { level: 'error', message: hit.message } });
    this.#store(run, { type: 'status', payload: { status: 'failed', reason: hit.reason } });
    this.#end(run, 'failed', hit.reason);
    runnerHub(this.#ctx).cancel(run.id);
    this.log(`Lauf ${run.id} gestoppt: ${hit.reason} (${hit.scope}).`);
    this.#ctx.events.publish({
      type: 'run.limit_exceeded',
      project_id: project.id,
      data: { run_id: run.id, reason: hit.reason, scope: hit.scope },
    });
  }

  /**
   * Hard wall-clock limit (HL-4), independent of what the runner or terminal does: a run that is
   * still working a grace period after `max_runtime_min` is ended as `timed_out` and cancelled.
   */
  #enforceRuntime(now: number): void {
    for (const run of this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES)) {
      if (!run.started_at || this.#parked(run)) continue;
      const card = this.#ctx.repos.cards.get(run.card_id);
      const project = card && this.#ctx.repos.projects.get(card.project_id);
      if (!card || !project) continue;
      const { max_runtime_min } = runLimits(this.#ctx, card, project);
      if (now < Date.parse(run.started_at) + max_runtime_min * 60_000 + RUNTIME_GRACE_MS) continue;
      this.#trackRunnerStop(run);
      this.#store(run, { type: 'status', payload: { status: 'timed_out', reason: 'timed_out' } });
      this.#end(run, 'timed_out', 'timed_out');
      runnerHub(this.#ctx).cancel(run.id);
    }
  }

  /** Warns once a day at 80 % of the daily budget (PLAN 6.9). */
  #checkBudget(): void {
    const state = automationState(this.#ctx);
    const today = dayKey(new Date(), this.#ctx.repos.settings.getValue('timezone'));
    if (!state.budget_warning || this.#budgetWarned === today) return;
    this.#budgetWarned = today;
    this.log(`Tagesbudget zu mindestens 80 % verbraucht.`);
    this.#ctx.events.publish({ type: 'budget.warning', project_id: null, data: state });
  }
}

const services = new WeakMap<AppContext, RunService>();

export function runService(ctx: AppContext): RunService {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = new RunService(ctx)));
  return service;
}
