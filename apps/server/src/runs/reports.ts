import type { AppContext } from '../context.ts';
import { ownRun, isParked, openQuestion, dialogOf, shellLocked, renewLease } from './state.ts';
import { NOT_COMPLETED, type RunCommands } from './common.ts';
import { bookFinishCost, applyCost } from './run-costs.ts';
import { trackRunnerStop, recordRunnerEffects, replayable } from './effects.ts';
import type { RunJournal } from './journal.ts';
import type { RunEnding } from './ending.ts';
import type { RunRecovery } from './recovery.ts';
import type { RunDialogs } from './dialogs.ts';
import { settlePreconfirmed, unresolved } from './external.ts';
import { isFinalStatus, type Run } from '@runlane/shared';
import { approvalsOfRun } from '../approvals/store.ts';
import { addSystemComment } from '../board/system-comments.ts';
import { systemLog } from '@runlane/shared';
import { checkedResult } from './system-texts.ts';
import { apiCard } from '../board/common.ts';
import type {
  RunArtifactMessage,
  RunEventMessage,
  RunFinishedMessage,
  RunWorkspaceMessage,
} from '../runners/dispatcher.ts';
import { runnerHub } from '../runners/hub.ts';
import { mergeUsage, withEstimatedCost } from './costs.ts';
import { runActor } from './movement.ts';
import { atomically } from './transitions.ts';
import { getPolicy, isManaged, standing } from '../automation/store.ts';
import { automationState, dayKey, spentToday } from './settings.ts';
import {
  CONFIG_REASONS,
  nextRetryDelay,
  PREPARE_RETRIES,
  prepareRetryDelay,
  retriesBefore,
} from './retry.ts';
import { ownedCard } from '../automation/owner.ts';
import { limitExhausted } from '../automation/resume.ts';
import { lateSuccessMarkers, RUN_RECOVERED } from './lost.ts';
import { exceededLimit, spentTodayInProject } from './limits.ts';

/**
 * Runner event `n` is stored as `(n + 1) * SEQ_STEP`; events of the server take the numbers in
 * between, so the order is kept and repeats of the runner are recognised.
 */
const SEQ_STEP = 1000;

/** `exit_reason`s of a report that does not prove the agent is gone. */
const UNCONFIRMED_STOPS = new Set(['stop_unconfirmed', 'cancel_failed', 'run_not_found']);

/** The longest wait for the reset of a usage limit that Runlane plans on its own. */
const LIMIT_WAIT_MS = 24 * 3_600_000;

/** What a runner reports about its run, up to the end, and the limits checked on the way. */
export class RunReports {
  #ctx: AppContext;
  #journal: RunJournal;
  #ending: RunEnding;
  #recovery: RunRecovery;
  #dialogs: RunDialogs;
  #service: RunCommands;
  #budgetWarned = '';

  constructor(
    ctx: AppContext,
    journal: RunJournal,
    ending: RunEnding,
    recovery: RunRecovery,
    dialogs: RunDialogs,
    service: RunCommands,
  ) {
    this.#ctx = ctx;
    this.#journal = journal;
    this.#ending = ending;
    this.#recovery = recovery;
    this.#dialogs = dialogs;
    this.#service = service;
  }

  async workspace(runnerId: string, message: RunWorkspaceMessage): Promise<void> {
    const run = ownRun(this.#ctx, runnerId, message.run_id, message);
    if (!run) return;
    const updated = this.#ctx.repos.runs.update(run.id, {
      workdir: message.workdir,
      branch: message.branch,
    })!;
    this.#journal.publish(updated);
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
    const run = ownRun(this.#ctx, runnerId, message.run_id, message);
    if (!run) return;
    const seq = (message.seq + 1) * SEQ_STEP;
    const { event } = message;
    const counted =
      event.type === 'usage'
        ? withEstimatedCost(this.#ctx.repos, run, mergeUsage(run.usage, event.payload))
        : null;
    if (event.type === 'usage') {
      applyCost(this.#ctx, this.#journal, run, 'runner:' + seq, 'usage', counted?.cost_usd);
    }
    if (this.#ctx.repos.runEvents.findBySeq(run.id, seq)) return;
    this.#journal.store(run, event, seq);
    // Late events of a cancelled or lost run are kept for the transcript only.
    if (isFinalStatus(run.status)) return;
    renewLease(this.#ctx, run.id);
    // A terminal that is now ready for an answer that came early.
    if (event.type === 'status' && event.payload.status === 'needs_input') {
      const early = openQuestion(this.#ctx, run.id) ? dialogOf(this.#ctx, run).answer : null;
      if (early !== null) runnerHub(this.#ctx).input(run.id, early);
    }
    if (event.type === 'status') {
      this.#ending.advance(run, event.payload.status, event.payload.reason);
    } else if (event.type === 'usage') {
      const updated = this.#ctx.repos.runs.update(run.id, {
        usage: counted,
      })!;
      this.#journal.publish(updated);
      this.#checkBudget();
      this.#enforceLimits(updated);
    }
  }

  async artifact(runnerId: string, message: RunArtifactMessage): Promise<void> {
    const run = ownRun(this.#ctx, runnerId, message.run_id, message);
    if (!run) return;
    this.#journal.store(run, {
      type: 'artifact',
      payload: { name: message.name, sha256: message.sha256 },
    });
  }

  async finished(runnerId: string, message: RunFinishedMessage): Promise<void> {
    const run = ownRun(this.#ctx, runnerId, message.run_id, message);
    if (!run) {
      // Fenced report of a run that was already given up: it changes nothing but the cost ledger,
      // because the money it names was spent.
      const given = this.#ctx.repos.runs.get(message.run_id);
      if (given?.runner_id === runnerId && isFinalStatus(given.status)) {
        bookFinishCost(this.#ctx, this.#journal, given, message);
        this.#checkBudget();
      }
      return;
    }
    const merged = message.usage ? mergeUsage(run.usage, message.usage) : run.usage;
    // Tokens without a price: estimated, booked and shown as such (P4-8).
    const usage = withEstimatedCost(this.#ctx.repos, run, merged);
    bookFinishCost(
      this.#ctx,
      this.#journal,
      run,
      usage?.cost_estimated ? { ...message, usage } : message,
    );
    const reported = run.result;
    let result = checkedResult(this.#ctx.redactor.redactDeep(message.result));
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
      // Without these reasons the runner has seen the agent end.
      if (!UNCONFIRMED_STOPS.has(message.exit_reason ?? ''))
        settlePreconfirmed(this.#ctx, run.card_id, run.id);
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
      this.#journal.publish(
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
      recordRunnerEffects(this.#ctx, updated);
    }
    if (unresolved(this.#ctx.repos.cardEvents.listByCard(run.card_id)).length) {
      this.#ending.fail(updated, 'external_unknown');
      this.#checkBudget();
      return;
    }
    if (message.status === 'succeeded' && openQuestion(this.#ctx, run.id)) {
      this.#dialogs.park(updated);
      this.#checkBudget();
      return;
    }
    // Waiting for a decision is no failure, also if the agent did not stop in time.
    if (message.status === 'succeeded' || message.status === 'timed_out') {
      // A call that was approved and executed while the agent still worked needs no new run.
      const approval =
        approvalsOfRun(this.#ctx, run.id)
          .filter((a) => !a.request.used_at)
          .at(-1) ?? (message.status === 'succeeded' ? this.#dialogs.planOf(updated) : undefined);
      if (approval) {
        this.#dialogs.parkForApproval(updated.id, approval.id);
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
    // The same holds if the provider refused the very first request: no answer, no tool.
    const harmless =
      untouched || (limited && (shellLocked(this.#ctx, updated) || this.#idle(updated)));
    if (status !== 'succeeded' && run.executor !== 'fake' && !harmless)
      recordRunnerEffects(this.#ctx, updated);
    this.#journal.store(updated, {
      type: 'status',
      payload: { status, ...(exit_reason ? { reason: exit_reason } : {}) },
    });
    let delay: number | null = null;
    if (status === 'failed' && replayable(this.#ctx, updated)) {
      if (message.phase === 'prepare' && !configuration)
        delay = prepareRetryDelay(this.#ctx, updated, this.#service.random);
      else if (limited && message.retry_at && (run.executor === 'fake' || harmless))
        delay = this.#limitDelay(updated, message.retry_at);
      else delay = nextRetryDelay(this.#ctx, { ...updated, exit_reason }, this.#service.random);
    }
    if (limited) this.#noteUsageLimit(updated, message.retry_at ?? null, delay !== null);
    const ended = this.#ending.end(updated, status, exit_reason, delay === null);
    if (delay !== null) this.#recovery.retryLater(ended, delay);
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
      this.#journal.store(recovered, { type: 'status', payload: { status: 'succeeded' } });
      cardEvents.create({
        card_id: run.card_id,
        actor: 'system',
        type: RUN_RECOVERED,
        payload: { run_id: run.id },
      });
      this.#journal.publish(recovered);
      this.#ending.report(recovered);
      this.#ctx.events.defer(() => this.#service.onRunEnded(recovered));
    });
    this.#checkBudget();
    return true;
  }

  /** The agent wrote nothing and used no tool. */
  #idle(run: Run): boolean {
    return (
      run.usage?.output_tokens === 0 &&
      !this.#ctx.repos.runEvents
        .listByRun(run.id)
        .some(({ type }) => type === 'tool_call' || type === 'tool_result')
    );
  }

  /** A run that would wait for days blocks its card: then a person decides, e.g. for another model. */
  #limitDelay(run: Run, retryAt: string): number | null {
    const delay = Math.max(0, Date.parse(retryAt) - Date.now());
    if (ownedCard(this.#ctx, this.#ctx.repos.cards.get(run.card_id)!))
      if (limitExhausted(this.#ctx, run)) return null;
    return delay <= LIMIT_WAIT_MS && retriesBefore(this.#ctx, run) < PREPARE_RETRIES ? delay : null;
  }

  #noteUsageLimit(run: Run, resetAt: string | null, automatic: boolean): void {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    const goesOn =
      automatic ||
      (isManaged(this.#ctx, card.id) && standing(getPolicy(this.#ctx, card.project_id)));
    this.#ctx.repos.cardEvents.create({
      card_id: run.card_id,
      actor: 'system',
      type: 'usage_limit',
      payload: { run_id: run.id, reset_at: resetAt, automatic: goesOn },
    });
    addSystemComment(this.#ctx, run.card_id, 'usage.limit', {
      ...(resetAt && { when: { code: 'usage.reset', params: { time: resetAt } } }),
      next: { code: goesOn ? 'usage.next_automatic' : 'usage.next_manual' },
    });
  }

  /**
   * Stops a running run whose usage exceeds the run, project or daily limits (HL-4): the run ends
   * as `failed` with the limit as reason, the card gets the event and the runner gets `cancel`.
   */
  #enforceLimits(run: Run): void {
    if (isFinalStatus(run.status) || isParked(this.#ctx, run)) return;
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
    trackRunnerStop(this.#ctx, run);
    this.#journal.store(run, systemLog('error', hit.text.code, hit.text.params));
    this.#journal.store(run, { type: 'status', payload: { status: 'failed', reason: hit.reason } });
    this.#ending.end(run, 'failed', hit.reason);
    runnerHub(this.#ctx).cancel(run.id);
    this.#service.log(`Lauf ${run.id} gestoppt: ${hit.reason} (${hit.scope}).`);
    this.#ctx.events.publish({
      type: 'run.limit_exceeded',
      project_id: project.id,
      data: { run_id: run.id, reason: hit.reason, scope: hit.scope },
    });
  }

  /** Warns once a day at 80 % of the daily budget (PLAN 6.9). */
  #checkBudget(): void {
    const state = automationState(this.#ctx);
    const today = dayKey(new Date(), this.#ctx.repos.settings.getValue('timezone'));
    if (!state.budget_warning || this.#budgetWarned === today) return;
    this.#budgetWarned = today;
    this.#service.log(`Tagesbudget zu mindestens 80 % verbraucht.`);
    this.#ctx.events.publish({ type: 'budget.warning', project_id: null, data: state });
  }
}
