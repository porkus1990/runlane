import type { AppContext } from '../context.ts';
import { isParked, renewLease } from './state.ts';
import { ACTIVE_STATUSES, OPEN_STATUSES, LEASE_MS, type RunCommands } from './common.ts';
import { trackRunnerStop } from './effects.ts';
import type { RunJournal } from './journal.ts';
import type { RunEnding } from './ending.ts';
import type { RunRecovery } from './recovery.ts';
import { runHandoffsCurrent } from '../planning/handoffs.ts';
import { type Run } from '@runlane/shared';
import { announce as announceApproval } from '../approvals/store.ts';
import { systemLog } from '@runlane/shared';
import { addSystemComment } from '../board/system-comments.ts';
import { cardRef } from '../board/common.ts';
import { runnerHub } from '../runners/hub.ts';
import { executionCurrent } from '../runners/execution.ts';
import { reconcileCosts } from './costs.ts';
import {
  announceParked,
  PARKED_EXPIRED,
  PARKED_WARNING_LEAD_MS,
  PARKED_WARNING_MESSAGE,
  parkedDeadline,
} from './parked.ts';
import { graceMs } from './lost.ts';
import { runLimits } from './limits.ts';

/** The runner stops itself at the limit; the server waits this long before it does. */
const RUNTIME_GRACE_MS = 120_000;
const SWEEP_LOSS_LIMIT = 200;

/** The periodic care of open runs: leases, deadlines, limits and old worktrees. */
export class RunMaintenance {
  #ctx: AppContext;
  #journal: RunJournal;
  #ending: RunEnding;
  #recovery: RunRecovery;
  #service: RunCommands;
  /** Per runner: the last look, the last full list and the cards it was told since then. */
  #retired = new Map<string, { checked: number; full: number; told: Set<string> }>();

  constructor(
    ctx: AppContext,
    journal: RunJournal,
    ending: RunEnding,
    recovery: RunRecovery,
    service: RunCommands,
  ) {
    this.#ctx = ctx;
    this.#journal = journal;
    this.#ending = ending;
    this.#recovery = recovery;
    this.#service = service;
  }

  /**
   * Periodic care: renews the leases of runs with a connected runner and fails the others once
   * their lease expired. A run that stays `claimed` is not renewed: the assignment got lost.
   */
  sweep(now = Date.now()): void {
    // Giving a run up is expensive and synchronous: the rest waits for the next tick.
    let losses = 0;
    const lose = (run: Run) => {
      if (losses++ < SWEEP_LOSS_LIMIT) this.#recovery.lose(run);
    };
    reconcileCosts(this.#ctx, new Date(now));
    const hub = runnerHub(this.#ctx);
    const open = this.#ctx.repos.runs.listByStatus(OPEN_STATUSES);
    for (const run of open) {
      if (!runHandoffsCurrent(this.#ctx, run.id)) {
        this.#service.cancel(run.id, 'system');
        continue;
      }
      if (run.status === 'queued') {
        const strict =
          this.#ctx.repos.jobs.findByRun(run.id)?.payload.strict_cost_required === true;
        if (strict && this.#ctx.repos.plans.attemptForRun(run.id)) {
          const hold = this.#ctx.repos.costs.hold(run.id);
          if (!hold || hold.state === 'void') this.#ending.fail(run, 'costs.reservation_expired');
        }
        continue;
      }
      if (isParked(this.#ctx, run)) continue;
      const job = this.#ctx.repos.jobs.findByRun(run.id);
      if (run.runner_id && job && !executionCurrent(this.#ctx, run)) {
        trackRunnerStop(this.#ctx, run);
        this.#ending.fail(run, 'execution.profile_changed');
        hub.cancel(run.id);
        continue;
      }
      const connected = !!run.runner_id && hub.isConnected(run.runner_id);
      if (run.status !== 'claimed' && connected) {
        renewLease(this.#ctx, run.id, false, now);
      } else if (!job?.lease_until) {
        lose(run);
      } else if (Date.parse(job.lease_until) < now) {
        const lastContact = Date.parse(job.lease_until) - LEASE_MS;
        // Connected but never started: the assignment got lost.
        if (connected || now >= lastContact + graceMs(this.#ctx)) lose(run);
        else this.#recovery.markDisconnected(run, lastContact);
      }
    }
    this.#retireWorktrees(now);
    this.#enforceRuntime(now);
    this.#expireParked(now);
    // Picks up work after a new day, a changed budget or a lifted pause.
    hub.wake();
  }

  /**
   * A merged or finished card gives its worktrees back within a minute. Once an hour the runner
   * gets the full list again, in case it was busy or restarted in between.
   */
  #retireWorktrees(now: number): void {
    const hub = runnerHub(this.#ctx);
    const { repos } = this.#ctx;
    const due = repos.runners
      .list()
      .filter(
        (r) => hub.isConnected(r.id) && now - (this.#retired.get(r.id)?.checked ?? 0) >= 60_000,
      );
    if (!due.length) return;
    const recent = repos.runs.listStartedSince(new Date(now - 60 * 86_400_000).toISOString());
    for (const runner of due) {
      const last = this.#retired.get(runner.id);
      const full = !last || now - last.full >= 3_600_000;
      const told = full ? new Set<string>() : last.told;
      this.#retired.set(runner.id, { checked: now, full: full ? now : last.full, told });
      const ids = new Set(recent.filter((r) => r.runner_id === runner.id).map((r) => r.card_id));
      const cards = [...ids].flatMap((id) => {
        const card = repos.cards.get(id);
        if (!card) return [];
        const done =
          card.archived ||
          card.pr?.state === 'merged' ||
          repos.columns.get(card.column_id)?.role === 'done';
        // Reopened: it is told again the next time it is done.
        if (!done) told.delete(id);
        if (!done || told.has(id)) return [];
        told.add(id);
        const project = repos.projects.get(card.project_id);
        return project ? [{ slug: project.slug, number: card.number }] : [];
      });
      if (cards.length) hub.retire(runner.id, cards.slice(0, 1000));
    }
  }

  /**
   * Parked runs (HL-5): warns once a day before the deadline and ends a run whose wait ran out.
   * The state is in the database (`updated_at`, the warning event), so a restart keeps it.
   */
  #expireParked(now: number): void {
    const ctx = this.#ctx;
    for (const run of ctx.repos.runs.listByStatus(['needs_input', 'awaiting_approval'])) {
      if (!isParked(this.#ctx, run)) continue;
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
          this.#journal.store(run, {
            type: 'approval',
            payload: { approval_id: expired.id, status: 'expired' },
          });
          announceApproval(ctx, 'expired', expired);
        }
        this.#journal.store(run, {
          type: 'status',
          payload: { status: 'cancelled', reason: PARKED_EXPIRED },
        });
        const ended = this.#ending.end(run, 'cancelled', PARKED_EXPIRED);
        addSystemComment(ctx, card.id, 'parked.expired', {
          attempt: run.attempt,
          days: ctx.config.parkedDays,
        });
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
        this.#journal.store(run, systemLog('warn', 'log.parked_warning'));
        addSystemComment(ctx, card.id, 'parked.warning', { attempt: run.attempt });
        announceParked(ctx, notice('warning', run));
      }
    }
  }

  /**
   * Hard wall-clock limit (HL-4), independent of what the runner or terminal does: a run that is
   * still working a grace period after `max_runtime_min` is ended as `timed_out` and cancelled.
   */
  #enforceRuntime(now: number): void {
    for (const run of this.#ctx.repos.runs.listByStatus(ACTIVE_STATUSES)) {
      if (!run.started_at || isParked(this.#ctx, run)) continue;
      const card = this.#ctx.repos.cards.get(run.card_id);
      const project = card && this.#ctx.repos.projects.get(card.project_id);
      if (!card || !project) continue;
      const { max_runtime_min } = runLimits(this.#ctx, card, project);
      if (now < Date.parse(run.started_at) + max_runtime_min * 60_000 + RUNTIME_GRACE_MS) continue;
      trackRunnerStop(this.#ctx, run);
      this.#journal.store(run, {
        type: 'status',
        payload: { status: 'timed_out', reason: 'timed_out' },
      });
      this.#ending.end(run, 'timed_out', 'timed_out');
      runnerHub(this.#ctx).cancel(run.id);
    }
  }
}
