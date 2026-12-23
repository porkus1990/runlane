import type { AppContext } from '../context.ts';
import { ownRun, isParked } from './state.ts';
import { ACTIVE_STATUSES, INTERRUPTED_BY_SHUTDOWN, LEASE_MS, type RunCommands } from './common.ts';
import { trackRunnerStop, markUncertain, replayable } from './effects.ts';
import type { RunJournal } from './journal.ts';
import type { RunEnding } from './ending.ts';
import { unresolved } from './external.ts';
import { isFinalStatus, type Run } from '@runlane/shared';
import { AppError } from '../errors.ts';
import { executionCurrent } from '../runners/execution.ts';
import { nextRetryDelay } from './retry.ts';
import {
  CONNECTION_LOST,
  CONNECTION_RESTORED,
  graceMs,
  isConnectionLost,
  RUN_LOST,
} from './lost.ts';

/** Runs that lose their runner or their server: notice, giving up, queueing again. */
export class RunRecovery {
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

  async reconcile(runnerId: string, runningRuns: string[]): Promise<{ cancel: string[] }> {
    for (const run of this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES)) {
      if (run.runner_id !== runnerId) continue;
      if (runningRuns.includes(run.id)) this.#markReconnected(run);
      // A runner that does not know the run any more (restarted) has lost it for good.
      else if (!isParked(this.#ctx, run)) this.lose(run);
    }
    const cancel = runningRuns.filter((id) => {
      const run = ownRun(this.#ctx, runnerId, id);
      if (!run || isFinalStatus(run.status)) return true;
      if (executionCurrent(this.#ctx, run)) return false;
      trackRunnerStop(this.#ctx, run);
      this.#ending.fail(run, 'execution.profile_changed');
      return true;
    });
    return { cancel };
  }

  async runnerSilent(runnerId: string): Promise<void> {
    for (const run of this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES)) {
      if (run.runner_id !== runnerId || isParked(this.#ctx, run)) continue;
      const lease = this.#ctx.repos.jobs.findByRun(run.id)?.lease_until;
      this.markDisconnected(run, lease ? Date.parse(lease) - LEASE_MS : Date.now());
    }
  }

  async runnerLost(runnerId: string): Promise<void> {
    for (const run of this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES)) {
      if (run.runner_id === runnerId && !isParked(this.#ctx, run)) this.lose(run);
    }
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
      if (!run.runner_id || !runnerIds.includes(run.runner_id) || isParked(this.#ctx, run))
        continue;
      count++;
      if (markUncertain(this.#ctx, run) || !replayable(this.#ctx, run)) {
        this.#ending.fail(run, 'external_unknown');
        continue;
      }
      this.#journal.store(run, {
        type: 'status',
        payload: { status: 'cancelled', reason: 'interrupted_by_shutdown' },
      });
      const ended = this.#ending.end(run, 'cancelled', INTERRUPTED_BY_SHUTDOWN, false);
      try {
        this.#service.enqueue(ended.card_id, { actor: 'system', parent: ended, requeue: true });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        this.#ending.report(ended);
      }
    }
    return count;
  }

  /** The first 90 s without a runner: only a notice, the run stays and the card stays locked. */
  markDisconnected(run: Run, lastContact: number): void {
    if (isConnectionLost(this.#ctx, run)) return;
    const grace_until = new Date(lastContact + graceMs(this.#ctx)).toISOString();
    this.#ctx.repos.cardEvents.create({
      card_id: run.card_id,
      actor: 'system',
      type: CONNECTION_LOST,
      payload: { run_id: run.id, runner_id: run.runner_id, grace_until },
    });
    this.#journal.store(run, {
      type: 'log',
      payload: { level: 'warn', message: `Verbindung verloren. Warten bis ${grace_until}.` },
    });
    this.#journal.publish(run);
  }

  #markReconnected(run: Run): void {
    if (!isConnectionLost(this.#ctx, run)) return;
    this.#ctx.repos.cardEvents.create({
      card_id: run.card_id,
      actor: 'system',
      type: CONNECTION_RESTORED,
      payload: { run_id: run.id },
    });
    this.#journal.store(run, {
      type: 'log',
      payload: { level: 'info', message: 'Verbindung wieder da.' },
    });
    this.#journal.publish(run);
  }

  /** `runner_lost`: the run is given up; retries only when the outcome is safe to replay. */
  lose(lost: Run): void {
    if (isFinalStatus(lost.status)) return;
    // The epoch is only raised once something follows the run (`enqueue`): until then a success
    // of the same assignment still counts, afterwards everything of it is stale (HL-2).
    const run = lost;
    const pending = unresolved(this.#ctx.repos.cardEvents.listByCard(run.card_id)).length > 0;
    const uncertain = markUncertain(this.#ctx, run);
    const reason = uncertain || pending ? 'external_unknown' : 'runner_lost';
    const delay =
      reason === 'runner_lost' && replayable(this.#ctx, run)
        ? nextRetryDelay(this.#ctx, { ...run, exit_reason: reason }, this.#service.random)
        : null;
    this.#ctx.repos.cardEvents.create({
      card_id: run.card_id,
      actor: 'system',
      type: RUN_LOST,
      payload: { run_id: run.id, runner_id: run.runner_id, reason, epoch: run.epoch ?? 0 },
    });
    this.#journal.store(run, { type: 'status', payload: { status: 'failed', reason } });
    const failed = this.#ending.end(run, 'failed', reason, delay === null);
    if (delay !== null) this.retryLater(failed, delay);
  }

  /**
   * Queues a transiently failed run again, to start after `delayMs` (HL-7). The daily limit of
   * the card still applies; if the card cannot take a new run, the failure is reported as usual.
   */
  retryLater(failed: Run, delayMs: number): void {
    const notBefore = new Date(Date.now() + delayMs).toISOString();
    try {
      this.#service.enqueue(failed.card_id, {
        actor: 'system',
        parent: failed,
        notBefore,
        // A repeat of a failed start is no new attempt of the card.
        automaticRetry: ['prepare_failed', 'usage_limit'].includes(failed.exit_reason ?? ''),
      });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      this.#ending.report(failed);
    }
  }
}
