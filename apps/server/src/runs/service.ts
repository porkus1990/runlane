/**
 * The run service (AP 2.1): queue (`jobs`), state machine (PLAN 5.6), limits (PLAN 6.9) and the
 * server side of the runner protocol (`Dispatcher`). Every run owns one `run` job from queueing
 * until its end; while a runner works on it the job's lease is renewed, an expired lease fails the
 * run. Other modules get the service with `runService(app.ctx)`.
 *
 * This is the public face; the work is done in the files next to it:
 * - `enqueue.ts`, `claim.ts`, `capacity.ts`: queueing and handing runs to runners
 * - `dialogs.ts`: questions, approvals, waiting and going on
 * - `content.ts`: repository, executor, prompt, plugins and secrets of a run
 * - `reports.ts`: what the runner reports, up to the end; `run-costs.ts`: the money
 * - `maintenance.ts`, `recovery.ts`: periodic care and lost runs
 * - `ending.ts`, `journal.ts`, `state.ts`, `effects.ts`: shared by the above
 */
import type { ErrLog } from '../log.ts';
import { type GatewayConfig } from '@runlane/mcp-gateway';
import { runKnowledgeEntries } from '../planning/context.ts';
import { runHandoffsCurrent } from '../planning/handoffs.ts';
import {
  type CostPreview,
  type QuestionChoices,
  isFinalStatus,
  type Actor,
  type Approval,
  type ApprovalLevel,
  type Card,
  type Project,
  type Run,
  type RunEventRecord,
  type Runner,
  type RunResult,
} from '@runlane/shared';
import { approvalLevel } from '../approvals/store.ts';
import { addComment } from '../board/cards.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import type {
  Assignment,
  Dispatcher,
  RunArtifactMessage,
  RunEventMessage,
  RunFinishedMessage,
  RunWorkspaceMessage,
} from '../runners/dispatcher.ts';
import { runnerHub } from '../runners/hub.ts';
import { costPreview } from './costs.ts';
import { followRun } from './movement.ts';
import { noteOwner } from '../automation/owner.ts';
import { suggestCriteria } from './criteria.ts';
import { atomically } from './transitions.ts';
import { OPEN_STATUSES, RESTRICTABLE, type ApprovalInput, type EnqueueOptions } from './common.ts';
import { RunJournal } from './journal.ts';
import { getRun, openRunOf, levelOf, isParked, openQuestion } from './state.ts';
import { fallbackExecutor, buildRunPrompt, pluginConfig } from './content.ts';
import { chooseRunModel, queueReasons, codeCapacity } from './capacity.ts';
import { trackRunnerStop } from './effects.ts';
import { RunEnding } from './ending.ts';
import { RunRecovery } from './recovery.ts';
import { RunDialogs } from './dialogs.ts';
import { RunReports } from './reports.ts';
import { RunMaintenance } from './maintenance.ts';
import { RunClaims } from './claim.ts';
import { RunQueue } from './enqueue.ts';

export {
  LEASE_MS,
  INTERRUPTED_BY_SHUTDOWN,
  ACTIVE_STATUSES,
  MCP_SERVER_NAME,
  MCP_PATH,
  GATE_PATH,
  PLUGINS_PATH,
  runSummary,
} from './common.ts';
export type { ApprovalInput, EnqueueOptions, RunSummary } from './common.ts';

export class RunService implements Dispatcher {
  #ctx: AppContext;
  #journal: RunJournal;
  #queue: RunQueue;
  #claims: RunClaims;
  #ending: RunEnding;
  #recovery: RunRecovery;
  #dialogs: RunDialogs;
  #reports: RunReports;
  #maintenance: RunMaintenance;
  /** Source of the backoff jitter; replaced in tests. */
  random: () => number = Math.random;
  /** Called whenever a run ends. */
  onRunEnded: (run: Run) => void = () => {};
  log: ErrLog = () => {};

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
    this.#journal = new RunJournal(ctx);
    this.#ending = new RunEnding(ctx, this.#journal, this);
    this.#recovery = new RunRecovery(ctx, this.#journal, this.#ending, this);
    this.#dialogs = new RunDialogs(ctx, this.#journal, this.#ending, this);
    this.#reports = new RunReports(
      ctx,
      this.#journal,
      this.#ending,
      this.#recovery,
      this.#dialogs,
      this,
    );
    this.#queue = new RunQueue(ctx, this.#journal);
    this.#claims = new RunClaims(ctx, this.#journal, this.#ending, this);
    this.#maintenance = new RunMaintenance(ctx, this.#journal, this.#ending, this.#recovery, this);
  }

  // Queue

  preview(card: Card, units?: Parameters<typeof costPreview>[5]): CostPreview {
    const { repos } = this.#ctx;
    const project = repos.projects.get(card.project_id);
    if (!project) throw notFound();
    const executor =
      card.agent_config.executor ??
      project.defaults.executor ??
      fallbackExecutor(this.#ctx, null, card);
    const model =
      card.agent_config.model ?? project.defaults.model ?? repos.settings.getValue('default_model');
    const level = approvalLevel(card, project);
    const prompt = buildRunPrompt(
      this.#ctx,
      card,
      project,
      level,
      null,
      runKnowledgeEntries(this.#ctx, card),
    );
    const { cost, selection } = chooseRunModel(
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
    return openRunOf(this.#ctx, cardId);
  }

  get(runId: string): Run {
    return getRun(this.#ctx, runId);
  }

  /** The gateway configuration of a working run as `claim` made it. */
  pluginConfig(run: Run): GatewayConfig | null {
    return pluginConfig(this.#ctx, run);
  }

  /** Snapshot dispatch constraints once per workspace request. Return no project names,
   * cost figures or runner identifiers to members of the project. */
  queueReasons(projects: ReadonlyMap<string, Project>) {
    return queueReasons(this.#ctx, projects);
  }

  /** Dry check for a manual code run. Queueing remains possible while runners are offline. */
  codeCapacity(card: Card) {
    return codeCapacity(this.#ctx, card);
  }

  /** Creates a queued run with its job and offers it to the runners. */
  enqueue(cardId: string, options: EnqueueOptions): Run {
    return this.#queue.enqueue(cardId, options);
  }

  /** "Erneut": a fresh run after one that did not succeed. */
  retry(runId: string, actor: Actor): Run {
    const parent = getRun(this.#ctx, runId);
    if (!['failed', 'cancelled', 'timed_out'].includes(parent.status)) {
      throw new AppError(409, 'runs.not_finished', 'Dieser Lauf kann nicht wiederholt werden.');
    }
    // After a usage limit the next run waits for its reset, also when a person asks for it.
    const reset = parent.exit_reason === 'usage_limit' ? this.#usageReset(parent) : null;
    return this.enqueue(parent.card_id, {
      actor,
      parent,
      ...(reset && Date.parse(reset) > Date.now()
        ? { notBefore: reset, limitedModel: parent.model }
        : {}),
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
  rework(runId: string, feedback: string, actor: Actor, comment = feedback): Run {
    const parent = getRun(this.#ctx, runId);
    if (!isFinalStatus(parent.status)) {
      throw new AppError(409, 'runs.active', 'Für diese Karte läuft schon ein Lauf.');
    }
    const byPerson = actor.startsWith('user:');
    const run = this.enqueue(parent.card_id, { actor, parent, feedback, byPerson });
    addComment(this.#ctx, parent.card_id, { body: comment, kind: 'comment' }, actor);
    return run;
  }

  interrupt(runId: string, actor: Actor): Run {
    const run = getRun(this.#ctx, runId);
    if (run.status !== 'running')
      throw new AppError(409, 'runs.not_active', 'Der Lauf ist nicht aktiv.');
    const stopped = this.#interrupted(run, actor);
    runnerHub(this.#ctx).cancel(run.id);
    followRun(this.#ctx, run.card_id, run.id, 'waiting');
    return stopped;
  }

  /**
   * The interrupt of "Jetzt umsteuern" (`messages.ts`), inside its transaction: the card stays
   * where it is and the runner only learns about it once the follow-up is committed.
   */
  stopForHint(runId: string, actor: Actor): Run {
    const stopped = this.#interrupted(getRun(this.#ctx, runId), actor);
    this.#ctx.events.defer(() => runnerHub(this.#ctx).cancel(runId));
    return stopped;
  }

  /** Tells listeners that something about this run changed. */
  changed(runId: string): void {
    this.#journal.publish(getRun(this.#ctx, runId));
  }

  #interrupted(run: Run, actor: Actor): Run {
    trackRunnerStop(this.#ctx, run);
    this.#journal.store(run, { type: 'status', payload: { status: 'cancelled', reason: actor } });
    return this.#ending.end(run, 'cancelled', 'interrupted', false);
  }

  cancel(runId: string, actor: Actor): Run {
    const run = getRun(this.#ctx, runId);
    if (isFinalStatus(run.status)) {
      throw new AppError(409, 'runs.not_active', 'Der Lauf ist schon beendet.');
    }
    trackRunnerStop(this.#ctx, run);
    this.#journal.store(run, { type: 'status', payload: { status: 'cancelled', reason: actor } });
    const cancelled = this.#ending.end(run, 'cancelled', 'cancelled');
    runnerHub(this.#ctx).cancel(run.id);
    return cancelled;
  }

  // Rückfragen und Freigaben, see `dialogs.ts`; `askUser` and `requestApproval` are tools of the
  // agent (MCP, AP 2.4)

  /** Answer to a question of the agent. */
  answer(
    runId: string,
    text: string,
    actor: Actor,
    input: { question_id?: string | undefined; option_id?: string | undefined } = {},
  ): Run {
    noteOwner(this.#ctx, getRun(this.#ctx, runId).card_id, actor, 'answer');
    return this.#dialogs.answer(runId, text, actor, input);
  }

  /**
   * Puts the question on the card and waits for the answer. The agent ends its turn afterwards;
   * the answer starts a run that continues the session (D-95).
   */
  askUser(runId: string, question: string, choices?: QuestionChoices): void {
    this.#dialogs.askUser(runId, question, choices);
  }

  hasOpenQuestion(runId: string): boolean {
    return openQuestion(this.#ctx, runId);
  }

  /** The level a working run was queued with. */
  levelOf(run: Run): ApprovalLevel {
    return levelOf(this.#ctx, run);
  }

  /** Creates the approval (or returns the pending one) and lets the run wait for it. */
  requestApproval(runId: string, input: ApprovalInput): Approval {
    return this.#dialogs.requestApproval(runId, input);
  }

  /** A human decided. A run whose agent is still ending its turn is picked up at `finished`. */
  decided(approval: Approval, actor: Actor): void {
    noteOwner(this.#ctx, getRun(this.#ctx, approval.run_id).card_id, actor, 'approval');
    this.#dialogs.decided(approval, actor);
  }

  /** The request ran out: the run is paused, not failed. */
  expired(approval: Approval): void {
    this.#dialogs.expired(approval);
  }

  /** "Fortsetzen" of a paused run: the agent has to ask again. */
  resume(approval: Approval, actor: Actor): Run {
    noteOwner(this.#ctx, getRun(this.#ctx, approval.run_id).card_id, actor, 'approval');
    return this.#dialogs.resume(approval, actor);
  }

  /** After a restart: creations that were approved but not finished. */
  resumeNewProjects(): void {
    this.#dialogs.resumeNewProjects();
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
    const run = getRun(this.#ctx, runId);
    this.#journal.publish(
      this.#ctx.repos.runs.update(run.id, { result: this.#ctx.redactor.redactDeep(result) })!,
    );
  }

  // Dispatcher

  claim(runner: Runner): Promise<Assignment | null> {
    return this.#claims.claim(runner);
  }

  workspace(runnerId: string, message: RunWorkspaceMessage): Promise<void> {
    return this.#reports.workspace(runnerId, message);
  }

  event(runnerId: string, message: RunEventMessage): Promise<void> {
    return this.#reports.event(runnerId, message);
  }

  artifact(runnerId: string, message: RunArtifactMessage): Promise<void> {
    return this.#reports.artifact(runnerId, message);
  }

  finished(runnerId: string, message: RunFinishedMessage): Promise<void> {
    return this.#reports.finished(runnerId, message);
  }

  reconcile(runnerId: string, runningRuns: string[]): Promise<{ cancel: string[] }> {
    return this.#recovery.reconcile(runnerId, runningRuns);
  }

  runnerSilent(runnerId: string): Promise<void> {
    return this.#recovery.runnerSilent(runnerId);
  }

  runnerLost(runnerId: string): Promise<void> {
    return this.#recovery.runnerLost(runnerId);
  }

  /** Shutdown of the server (HO-2), see `recovery.ts`. */
  interruptForShutdown(runnerIds: string[]): number {
    return this.#recovery.interruptForShutdown(runnerIds);
  }

  executionPolicyChanged(projectId: string): void {
    const ctx = this.#ctx;
    for (const run of ctx.repos.runs.listByStatus(OPEN_STATUSES)) {
      if (ctx.repos.cards.get(run.card_id)?.project_id !== projectId || isParked(this.#ctx, run))
        continue;
      trackRunnerStop(this.#ctx, run);
      this.#ending.fail(run, 'execution.profile_changed');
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

  // Care

  /** See `maintenance.ts`. */
  sweep(now = Date.now()): void {
    this.#maintenance.sweep(now);
  }

  // Events

  events(runId: string, after = -1): RunEventRecord[] {
    return this.#journal.events(runId, after);
  }

  /** Live events of one run, for the SSE stream. */
  subscribe(runId: string, listener: (event: RunEventRecord) => void): () => void {
    return this.#journal.subscribe(runId, listener);
  }
}

const services = new WeakMap<AppContext, RunService>();

export function runService(ctx: AppContext): RunService {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = new RunService(ctx)));
  return service;
}
