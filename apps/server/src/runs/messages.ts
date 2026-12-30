/**
 * Hints a person gives the agent while its run works. No executor takes typed input reliably, so
 * a hint always reaches the agent through a follow-up run that continues the session:
 * `after` once the run has finished, `now` by stopping it and continuing in one transaction.
 * Pending hints wait per card in `run_messages`; `enqueue` marks them used in the same
 * transaction that creates the run, so a hint starts at most one run.
 *
 * Interrupting a real agent leaves an open operation: its shell may already have pushed or
 * published. The owner's "now" is at the same time that check (for this interrupt only); for
 * everyone else the follow-up waits for the owner.
 */
import { noteOwner } from '../automation/owner.ts';
import { isFinalStatus, type Actor, type ApprovalLevel, type Run } from '@runlane/shared';
import type { RunMessage, RunMessageInput } from '@runlane/shared';
import { addSystemComment } from '../board/system-comments.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { NOT_COMPLETED, type EnqueueOptions } from './common.ts';
import { needsOwnerCheck, preconfirmExternal, unresolved } from './external.ts';
import { projectBudgetSpent } from './limits.ts';
import type { RunService } from './service.ts';
import { automationState } from './settings.ts';
import { getRun, levelOf, openRunOf } from './state.ts';
import { atomically } from './transitions.ts';

/** Most hints that may wait on one card. */
export const MAX_PENDING_HINTS = 20;
/** Hints listed for a card: the newest ones. */
const LIST_LIMIT = 100;

/**
 * Which new runs take the waiting hints along. Automatic ones (retry, repair, requeue after a
 * shutdown) only repeat or fix what was asked before; the hints wait for their end instead.
 */
export function takesHints(options: EnqueueOptions): boolean {
  if (options.repair || options.requeue || options.automaticRetry) return false;
  return !(options.notBefore && options.actor === 'system');
}

export const pendingHints = (ctx: AppContext, cardId: string): RunMessage[] =>
  ctx.repos.runMessages.pendingByCard(cardId);

const numbered = (hints: RunMessage[]) =>
  hints.map((hint, i) => `${i + 1}. ${hint.body}`).join('\n\n');

/** The section added to the prompt of a run that takes the hints along. */
export const hintSection = (hints: RunMessage[]) =>
  `## Hinweise aus dem Team\n\nSie kamen während der Arbeit dazu. Beachte sie in dieser Reihenfolge.\n\n${numbered(hints)}`;

/** The feedback of a run that is started for the hints alone. */
function feedbackFor(hints: RunMessage[], interrupted: boolean): string {
  return [
    interrupted
      ? 'Der vorige Lauf wurde mitten in der Arbeit unterbrochen. Ein Werkzeugaufruf kann halb ausgeführt sein: Prüfe zuerst den Stand im Arbeitsordner und wiederhole nichts, was schon außerhalb gewirkt hat.'
      : '',
    'Berücksichtige diese Hinweise in dieser Reihenfolge:',
    numbered(hints),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** A follow-up that the daily limits do not allow is not queued at all. */
function assertBudget(ctx: AppContext, parent: Run): void {
  const card = ctx.repos.cards.get(parent.card_id)!;
  const project = ctx.repos.projects.get(card.project_id)!;
  if (automationState(ctx).budget_exhausted || projectBudgetSpent(ctx, project))
    throw new AppError(409, 'runs.budget_exhausted', 'Das Tagesbudget ist verbraucht.');
}

/** Queues the follow-up of `parent` for the pending hints of its card. */
function followUp(
  ctx: AppContext,
  runs: RunService,
  parent: Run,
  interrupted: boolean,
  level: ApprovalLevel | undefined,
): Run {
  assertBudget(ctx, parent);
  return runs.enqueue(parent.card_id, {
    actor: 'system',
    parent,
    feedback: feedbackFor(pendingHints(ctx, parent.card_id), interrupted),
    hints: true,
    ...(level ? { level } : {}),
  });
}

/** The hints stay; they and the card say why nothing was started. */
function refused(ctx: AppContext, cardId: string, error: AppError): void {
  ctx.repos.runMessages.holdPending(cardId, error.code);
  addSystemComment(ctx, cardId, 'hint.refused', {
    error: { error: error.code, text: error.message },
  });
}

/**
 * Starts the follow-up for the hints that wait after `run`. `null` if none wait or the run could
 * not be queued; then the hints stay with the reason.
 */
export function dispatchHints(
  ctx: AppContext,
  runs: RunService,
  run: Run,
  level?: ApprovalLevel,
): Run | null {
  const card = ctx.repos.cards.get(run.card_id);
  if (!card || card.archived || !pendingHints(ctx, card.id).length) return null;
  try {
    return atomically(ctx, () => followUp(ctx, runs, run, false, level));
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    refused(ctx, card.id, error);
    return null;
  }
}

/** A run that did not succeed starts nothing: its hints stay until a person goes on. */
export function holdHints(ctx: AppContext, run: Run): void {
  if (!['failed', 'cancelled', 'timed_out'].includes(run.status)) return;
  const reason =
    run.exit_reason === 'usage_limit'
      ? 'hint_usage_limit'
      : run.status === 'cancelled'
        ? 'hint_run_cancelled'
        : 'hint_run_failed';
  ctx.repos.runMessages.holdPending(run.card_id, reason);
}

/** A final run that the hint may still follow; otherwise it stays where it is. */
const successful = (run: Run) => run.status === 'succeeded' || run.exit_reason === NOT_COMPLETED;

export function sendHint(
  ctx: AppContext,
  runs: RunService,
  runId: string,
  input: RunMessageInput,
  actor: Actor,
  /** A logged-in owner, never a token. */
  owner: boolean,
): { message: RunMessage; run: Run | null } {
  return atomically(ctx, () => {
    const run = getRun(ctx, runId);
    const card = ctx.repos.cards.get(run.card_id)!;
    if (card.archived || ctx.repos.projects.get(card.project_id)!.archived)
      throw new AppError(409, 'board.card_archived', 'Die Karte ist archiviert.');
    const body = ctx.redactor.redact(input.text);
    const repeat = ctx.repos.runMessages.findRepeat(run.id, actor, body);
    if (repeat) {
      const used = repeat.used_run_id ? ctx.repos.runs.get(repeat.used_run_id) : undefined;
      return { message: repeat, run: used ?? null };
    }
    if (pendingHints(ctx, card.id).length >= MAX_PENDING_HINTS)
      throw new AppError(409, 'runs.too_many_hints', 'Es warten schon zu viele Hinweise.', {
        limit: MAX_PENDING_HINTS,
      });
    noteOwner(ctx, card.id, actor, 'hint');
    const message = ctx.repos.runMessages.create({
      run_id: run.id,
      author: actor,
      body,
      mode: input.mode,
    });
    let next: Run | null = null;
    if (!isFinalStatus(run.status)) {
      // Before the agent works there is nothing to stop; a waiting run takes an answer instead.
      if (input.mode === 'now' && run.status === 'running')
        next = steer(ctx, runs, run, actor, owner);
    } else if (!openRunOf(ctx, card.id)) {
      // The run ended while the hint was on its way.
      const latest = ctx.repos.runs.listByCard(card.id).at(-1)!;
      if (successful(latest)) next = dispatchHints(ctx, runs, latest);
      else holdHints(ctx, latest);
    }
    runs.changed(run.id);
    return { message: ctx.repos.runMessages.get(message.id)!, run: next };
  });
}

/**
 * Interrupts `run` and queues the run that continues with the hints, both or neither. The runner
 * is told to stop only after that is committed.
 */
function steer(
  ctx: AppContext,
  runs: RunService,
  run: Run,
  actor: Actor,
  owner: boolean,
): Run | null {
  const level = levelOf(ctx, run);
  try {
    return atomically(ctx, () => {
      const open = () => unresolved(ctx.repos.cardEvents.listByCard(run.card_id));
      const before = new Set(open().map((e) => e.id));
      const stopped = runs.stopForHint(run.id, actor);
      // Only the marker this interrupt left, never a plugin call or an earlier run.
      const own = open().filter(
        (e) => !before.has(e.id) && e.payload.run_id === run.id && e.payload.awaiting_receipt,
      );
      const next = followUp(ctx, runs, stopped, true, level);
      if (owner)
        for (const event of own) preconfirmExternal(ctx, run.card_id, run.id, event.id, actor);
      ctx.repos.auditLog.create({
        actor,
        action: 'run.steered',
        target: run.id,
        details: { card_id: run.card_id, next_run_id: next.id, owner_confirmed: owner },
      });
      return next;
    });
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    // Nothing was stopped: the run works on and the hint waits for its end.
    refused(ctx, run.card_id, error);
    return null;
  }
}

export function listHints(ctx: AppContext, runId: string) {
  const run = getRun(ctx, runId);
  const open = openRunOf(ctx, run.card_id);
  return {
    messages: ctx.repos.runMessages.listByCard(run.card_id, LIST_LIMIT),
    /** The follow-up waits until a person checked what the interrupted run did outside. */
    waiting_for_check: open?.status === 'queued' && needsOwnerCheck(ctx, run.card_id),
  };
}

export function withdrawHint(
  ctx: AppContext,
  runs: RunService,
  runId: string,
  messageId: string,
): RunMessage {
  const run = getRun(ctx, runId);
  const message = ctx.repos.runMessages.get(messageId);
  // Only a hint of the same card: the permission was checked for the run in the address.
  if (!message || getRun(ctx, message.run_id).card_id !== run.card_id) throw notFound();
  if (message.state === 'used')
    throw new AppError(409, 'runs.hint_used', 'Dieser Hinweis ist schon bei einem Lauf.');
  if (message.state === 'withdrawn') return message;
  const withdrawn = ctx.repos.runMessages.update(message.id, { state: 'withdrawn' })!;
  runs.changed(run.id);
  return withdrawn;
}
