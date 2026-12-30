import { getPolicy, isManaged } from '../automation/store.ts';
import type { AppContext } from '../context.ts';
import type { RunService } from './service.ts';
import { CONFIRMED_KINDS, NOT_COMPLETED } from './common.ts';
import { closeCost } from './run-costs.ts';
import type { RunJournal } from './journal.ts';
import {
  type Card,
  canTransition,
  isFinalStatus,
  type Actor,
  type ApprovalLevel,
  parseSystemText,
  type Run,
  type RunStatus,
} from '@runlane/shared';
import { approvalsOfChain } from '../approvals/store.ts';
import { addComment } from '../board/cards.ts';
import { addSystemComment } from '../board/system-comments.ts';
import { resourceLocks } from '../mcp/resources.ts';
import { pluginHost } from '../plugins/host.ts';
import { runnerHub } from '../runners/hub.ts';
import { finishProject } from '../new-project/service.ts';
import { followRun, hasColumnFor, runActor, type Movement } from './movement.ts';
import { checkCriteria, deliverSuggestion } from './criteria.ts';
import { cardRef } from '../board/common.ts';
import { openFollowUps } from './follow-ups.ts';
import { deliverReview, isReview, requestReview, reviewedCard } from './review.ts';
import { REVIEW_UNAVAILABLE, reviewFindings } from '../automation/hands-free.ts';
import { ownedCard } from '../automation/owner.ts';
import { markRed, repairTests, repairUntested, testStop } from './repair.ts';
import { dispatchHints, holdHints, pendingHints } from './messages.ts';
import { atomically } from './transitions.ts';
import { getRun, levelOf } from './state.ts';

/** Plain words for configuration errors of a runner; other reasons are shown as they are. */
const CONFIG_TEXT: Record<string, string> = {
  repo_path_missing: 'Der Repository-Ordner wurde auf dem Runner nicht gefunden.',
  missing_tools: 'Dem Runner fehlen Pflichtwerkzeuge des Projekts (siehe Laufprotokoll).',
  agent_login_missing: 'Der Agent ist auf dem Runner nicht angemeldet.',
  runner_configuration: 'Der Runner kann diesen Lauf nicht ausführen (siehe Laufprotokoll).',
};

/** How a run moves on and ends: its status, what lands on the card and what is let go. */
export class RunEnding {
  #ctx: AppContext;
  #journal: RunJournal;
  #service: RunService;

  constructor(ctx: AppContext, journal: RunJournal, service: RunService) {
    this.#ctx = ctx;
    this.#journal = journal;
    this.#service = service;
  }

  /** Status reported by a runner while the run works; the end comes with `finished`. */
  advance(run: Run, to: RunStatus, reason: string | undefined): void {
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
    this.#journal.publish(updated);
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
    const message = this.#journal
      .events(run.id)
      .filter((e) => e.type === 'message' && e.payload.role === 'assistant')
      .at(-1);
    const body = reason || (message?.payload.text as string);
    const options = { kind: 'question', actor: runActor(run.id) } as const;
    // A reason Runlane's runner wrote itself keeps its code.
    const status = this.#journal
      .events(run.id)
      .filter((e) => e.type === 'status' && e.payload.status === 'needs_input')
      .at(-1);
    const own = parseSystemText(status?.payload);
    if (own && reason) addSystemComment(this.#ctx, run.card_id, own.code, own.params, options);
    else if (body) addComment(this.#ctx, run.card_id, { body, kind: 'question' }, runActor(run.id));
    else addSystemComment(this.#ctx, run.card_id, 'question.unnamed', undefined, options);
  }

  /** Moves a run into a final state and drops its job. */
  end(run: Run, status: RunStatus, exit_reason: string | null, move = true): Run {
    // With waiting hints the end and their follow-up are one step, also across a crash.
    if (move && pendingHints(this.#ctx, run.card_id).length)
      return atomically(this.#ctx, () => this.#end(run, status, exit_reason, move));
    return this.#end(run, status, exit_reason, move);
  }

  #end(run: Run, status: RunStatus, exit_reason: string | null, move: boolean): Run {
    closeCost(this.#ctx, run.id);
    let from = run.status;
    // E.g. `finished: succeeded` while the last report was a question.
    if (!canTransition(from, status)) {
      for (const step of ['preparing', 'running'] as const) {
        if (canTransition(from, step)) from = step;
      }
      if (!canTransition(from, status)) status = 'failed';
    }
    const now = new Date().toISOString();
    // Read before the job, and with it a column's level, is dropped.
    const level = levelOf(this.#ctx, run);
    const updated = this.#ctx.repos.runs.update(run.id, {
      status,
      exit_reason,
      started_at: run.started_at ?? (run.status === 'queued' ? null : now),
      finished_at: now,
    })!;
    this.close(updated);
    for (const approval of this.#ctx.repos.approvals.listPending()) {
      if (approval.run_id !== run.id) continue;
      this.#ctx.repos.approvals.update(approval.id, { status: 'expired' });
    }
    holdHints(this.#ctx, updated);
    this.#journal.publish(updated);
    if (move) this.report(updated, level);
    // The hub frees the runner's slot after this call returns.
    setImmediate(() => runnerHub(this.#ctx).wake());
    this.#ctx.events.defer(() => this.#service.onRunEnded(updated));
    return updated;
  }

  fail(run: Run, reason: string): void {
    this.#journal.store(run, { type: 'status', payload: { status: 'failed', reason } });
    this.end(run, 'failed', reason);
  }

  /** Comment and card movement for the end of a run (PLAN 7.2). */
  report(run: Run, level?: ApprovalLevel): void {
    const card = this.#ctx.repos.cards.get(run.card_id)!;
    const actor = runActor(run.id);
    if (run.status === 'succeeded') {
      this.#summary(card.id, run, actor);
      finishProject(this.#ctx, card);
      // Hints of the team go first: before an automatic rework, review or check.
      if (dispatchHints(this.#ctx, this.#service, run, level)) return;
      const red = run.result?.tests?.passed === false;
      // A rework that follows right away: the card stays where it is.
      if (red && repairTests(this.#ctx, this.#service, card, run)) return;
      if (repairUntested(this.#ctx, this.#service, card, run)) return;
      if (red) markRed(this.#ctx, card, run, 'tests', testStop(this.#ctx, card, run));
      const needsNoReview = [...CONFIRMED_KINDS, 'new_project'].includes(card.kind);
      let movement: Movement =
        run.result?.pr_url || !needsNoReview ? 'pr_opened' : ('done' as const);
      // Its findings are on the reviewed card; the review itself needs nobody.
      const review = isReview(this.#ctx, card.id);
      if (review) movement = 'done';
      if (movement === 'done' && this.#planRefused(run.id)) movement = 'waiting';
      if (
        movement === 'done' &&
        !review &&
        CONFIRMED_KINDS.includes(card.kind) &&
        run.result?.completed !== true
      ) {
        movement = 'waiting';
        addSystemComment(this.#ctx, card.id, 'run.unconfirmed', { attempt: run.attempt });
      }
      if (movement === 'done' && !review) {
        const open = openFollowUps(this.#ctx, card.id);
        if (open.length > 0) {
          movement = 'waiting';
          const project = this.#ctx.repos.projects.get(card.project_id)!;
          const refs = open.map((c) => cardRef(project, c)).join(', ');
          addSystemComment(this.#ctx, card.id, 'run.follow_ups', { refs });
        }
      }
      followRun(this.#ctx, card.id, run.id, movement);
      deliverReview(this.#ctx, this.#service, card, run);
      checkCriteria(this.#ctx, card, run);
      deliverSuggestion(this.#ctx, card, run);
      const policy = isManaged(this.#ctx, card.id) ? getPolicy(this.#ctx, card.project_id) : null;
      const autoReview = policy && (policy.review || policy.goal !== 'pr');
      if (
        card.kind === 'code' &&
        (card.agent_config.review_after_success || autoReview) &&
        !card.archived
      ) {
        let review: string | null = null;
        try {
          review = atomically(this.#ctx, () =>
            requestReview(
              this.#ctx,
              this.#service,
              autoReview
                ? {
                    ...card,
                    agent_config: {
                      ...card.agent_config,
                      review_after_success: card.agent_config.review_after_success ?? 'same',
                    },
                  }
                : card,
              run,
            ),
          );
        } catch {
          addSystemComment(this.#ctx, card.id, 'review.not_started');
        }
        // A rule asks for a review that cannot be had: nothing is merged without the owner.
        if (autoReview && !review)
          this.#ctx.repos.cardEvents.create({
            card_id: card.id,
            actor: 'system',
            type: REVIEW_UNAVAILABLE,
            payload: { run_id: run.id },
          });
      }
    } else if (run.exit_reason === NOT_COMPLETED) {
      this.#summary(card.id, run, actor);
      const missing = run.result?.missing;
      addSystemComment(
        this.#ctx,
        card.id,
        missing === undefined ? 'run.not_completed_unexplained' : 'run.not_completed',
        { attempt: run.attempt },
        { rest: missing },
      );
      if (dispatchHints(this.#ctx, this.#service, run, level)) return;
      if (this.#reviewEnded(card, run)) return;
      // A refused plan is no failure (PLAN 6.6); without a column for failures the owner is asked.
      const waits = this.#planRefused(run.id) || !hasColumnFor(this.#ctx, card.id, 'failed');
      followRun(this.#ctx, card.id, run.id, waits ? 'waiting' : 'failed');
    } else if (run.status === 'failed' || run.status === 'timed_out') {
      const why =
        run.status === 'timed_out'
          ? { reason: 'timed_out', text: 'Zeitlimit erreicht' }
          : {
              reason: run.exit_reason ?? 'unknown',
              text: CONFIG_TEXT[run.exit_reason ?? ''] ?? run.exit_reason ?? 'unbekannt',
            };
      // A reason Runlane put into words itself is in the run log with its code.
      const logged = this.#journal
        .events(run.id)
        .filter((e) => e.type === 'log' && e.payload.message === run.exit_reason)
        .map((e) => parseSystemText(e.payload))
        .at(-1);
      addSystemComment(this.#ctx, card.id, 'run.failed', {
        attempt: run.attempt,
        why: logged && run.status !== 'timed_out' ? logged : why,
      });
      if (this.#reviewEnded(card, run)) return;
      followRun(this.#ctx, card.id, run.id, 'failed');
    } else if (run.status === 'cancelled') this.#reviewEnded(card, run);
  }

  /**
   * A review for the standing order that did not finish: serious findings count all the same, and
   * a new try is up to the reviewed card. The review itself never waits for the owner.
   */
  #reviewEnded(card: Card, run: Run): boolean {
    const target = reviewedCard(this.#ctx, card.id);
    if (!target) return false;
    const order = this.#ctx.repos.automation.byCard(target.id);
    if (run.status === 'cancelled' ? !order : !ownedCard(this.#ctx, target)) return false;
    followRun(this.#ctx, card.id, run.id, 'done');
    if (reviewFindings(run)) deliverReview(this.#ctx, this.#service, card, run);
    return true;
  }

  /** The agent's report, or the runner's fallback words with their code. */
  #summary(cardId: string, run: Run, actor: Actor): void {
    const summary = run.result?.summary;
    if (!summary) return;
    const own = parseSystemText(run.result?.system_texts?.find((t) => t.message === summary));
    const options = { kind: 'summary', actor } as const;
    if (own) addSystemComment(this.#ctx, cardId, own.code, own.params, options);
    else addComment(this.#ctx, cardId, { body: summary, kind: 'summary' }, actor);
  }

  /** The last plan of the run was not approved, so its action did not happen (PLAN 6.6). */
  #planRefused(runId: string): boolean {
    // The decision usually belongs to the run this one continues (AP 3.1).
    const plan = approvalsOfChain(this.#ctx, getRun(this.#ctx, runId))
      .filter((a) => a.kind === 'plan')
      .sort((a, b) => a.id.localeCompare(b.id))
      .at(-1);
    return plan !== undefined && plan.status !== 'approved';
  }

  /** The agent is gone: its job (and with it the run token) and its locks are dropped. */
  close(run: Run): void {
    const job = this.#ctx.repos.jobs.findByRun(run.id);
    if (job) this.#ctx.repos.jobs.delete(job.id);
    this.#ctx.events.defer(() => {
      resourceLocks(this.#ctx).releaseRun(run);
      pluginHost(this.#ctx).close(run.id);
    });
  }
}
