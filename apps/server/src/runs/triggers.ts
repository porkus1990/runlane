import { isManaged } from '../automation/store.ts';
/**
 * Column triggers (PLAN 7.1). A card entering a column is first stored as a `card.entered` job, so
 * a restart or open dependencies lose nothing; processing the job starts the run.
 */
import type { ErrLog } from '../log.ts';
import type { Actor, Job } from '@runlane/shared';
import type { SystemCode, SystemParam } from '@runlane/shared';
import { addSystemComment } from '../board/system-comments.ts';
import type { CardEntered } from '../board/hooks.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { ISSUE_SYNC_ACTOR } from '../issues/actor.ts';
import { isSyncActor } from '../sync/actor.ts';
import { missingText, prerequisites, recordBlockedStart } from './ready.ts';
import type { RunService } from './service.ts';

export const TRIGGER_JOB = 'card.entered';
const RECHECK_MS = 60_000;
const MAX_ATTEMPTS = 5;

interface TriggerPayload {
  card_id: string;
  column_id: string;
  actor: Actor;
  /** The "waiting for" comment is already on the card. */
  notified?: boolean;
}

const payloadOf = (job: Job) => job.payload as unknown as TriggerPayload;

/** Queues the trigger of a column for a card; the next tick of `Triggers` handles it. */
export function requestTrigger(
  ctx: AppContext,
  card_id: string,
  column_id: string,
  actor: Actor,
): void {
  ctx.repos.jobs.create({
    type: TRIGGER_JOB,
    run_at: new Date().toISOString(),
    payload: { card_id, column_id, actor },
  });
}

export class Triggers {
  #ctx: AppContext;
  #runs: RunService;
  log: ErrLog = () => {};

  constructor(ctx: AppContext, runs: RunService) {
    this.#ctx = ctx;
    this.#runs = runs;
  }

  entered({ card, from_column_id, to_column_id, actor, bulk }: CardEntered): void {
    const ctx = this.#ctx;
    // Cards moved by their own run must not start the next one.
    if (actor.startsWith('agent:')) {
      if (ctx.repos.runs.get(actor.slice('agent:'.length))?.card_id === card.id) {
        this.process();
        return;
      }
    }
    for (const job of ctx.repos.jobs.listByType(TRIGGER_JOB)) {
      if (payloadOf(job).card_id === card.id) ctx.repos.jobs.delete(job.id);
    }
    if (isManaged(ctx, card.id) || ctx.repos.plans.stepForCard(card.id)) return;
    const trigger = ctx.repos.columns.get(to_column_id)?.trigger;
    if (trigger?.on_enter !== 'start_run') {
      this.#withdraw(card.id, from_column_id, actor);
    } else if (
      // Every card of a bulk move would need its own decision to run.
      !bulk &&
      // Issue and sync texts are untrusted: what mirroring imports or moves never starts a run.
      actor !== ISSUE_SYNC_ACTOR &&
      !isSyncActor(actor) &&
      (!trigger.only_kinds || trigger.only_kinds.includes(card.kind))
    ) {
      requestTrigger(ctx, card.id, to_column_id, actor);
    }
    this.process();
  }

  /** Cards waiting for dependencies are checked at once, e.g. after another card moved. */
  process(now = Date.now(), all = true): void {
    for (const job of this.#ctx.repos.jobs.listByType(TRIGGER_JOB)) {
      const due = Date.parse(job.run_at) <= now;
      if (!due && !(all && payloadOf(job).notified)) continue;
      try {
        this.#start(job);
      } catch (error) {
        this.#postpone(job, error);
      }
    }
  }

  /** Pulling a card out of an execution column also takes back its queued run. */
  #withdraw(cardId: string, fromColumnId: string | null, actor: Actor): void {
    const from = fromColumnId ? this.#ctx.repos.columns.get(fromColumnId) : undefined;
    const run = this.#runs.openRun(cardId);
    if (from?.trigger?.on_enter === 'start_run' && run?.status === 'queued') {
      this.#runs.cancel(run.id, actor);
    }
  }

  #start(job: Job): void {
    const ctx = this.#ctx;
    const { card_id, column_id, actor, notified } = payloadOf(job);
    const card = ctx.repos.cards.get(card_id);
    const trigger = ctx.repos.columns.get(column_id)?.trigger;
    const done = () => void ctx.repos.jobs.delete(job.id);
    if (!card || card.archived || card.column_id !== column_id) return done();
    // A scheduled card waits for its time (PLAN 7.3); the scheduler triggers it.
    if (card.schedule || isManaged(ctx, card.id)) return done();
    if (trigger?.on_enter !== 'start_run' || this.#runs.openRun(card.id)) return done();

    const note = (code: SystemCode, params?: Record<string, SystemParam>) =>
      void addSystemComment(ctx, card.id, code, params);
    const { missing, waiting } = prerequisites(ctx, card, !!trigger.require_ready);
    if (missing.length > 0) {
      recordBlockedStart(ctx, card);
      note('start.incomplete', { missing: missing.map(missingText) });
      return done();
    }
    if (waiting.length > 0) {
      if (!notified) note('start.waiting', { refs: waiting.join(', ') });
      ctx.repos.jobs.update(job.id, {
        run_at: new Date(Date.now() + RECHECK_MS).toISOString(),
        payload: { card_id, column_id, actor, notified: true },
      });
      return;
    }
    try {
      this.#runs.enqueue(card.id, { actor, trigger });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      recordBlockedStart(ctx, card);
      note('start.refused', { error: { error: error.code, text: error.message } });
    }
    done();
  }

  #postpone(job: Job, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const attempts = job.attempts + 1;
    this.log('Auslöser fehlgeschlagen', error);
    if (attempts >= MAX_ATTEMPTS) {
      this.#ctx.repos.jobs.delete(job.id);
      return;
    }
    this.#ctx.repos.jobs.update(job.id, {
      attempts,
      last_error: this.#ctx.redactor.redact(message),
      run_at: new Date(Date.now() + attempts * RECHECK_MS).toISOString(),
    });
  }
}
