/**
 * Transitions that end one run and queue the next (P4-1). The decision, the end of the old run and
 * the new run are one database transaction; nothing is published before it committed, and if the
 * new run is refused the question or approval stays open with the reason.
 */
import type { Approval, Run } from '@runlane/shared';
import { addComment } from '../board/cards.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { announce, ttlHours } from '../approvals/store.ts';
import { followRun } from './movement.ts';

/**
 * Card events that void an answer whose follow-up run was refused (the question is open again).
 */
export const ANSWER_REJECTED = 'answer_rejected';

/** One transaction; events and other side effects follow the commit. */
export function atomically<T>(ctx: AppContext, work: () => T): T {
  return ctx.events.hold(() => ctx.db.transaction(() => work(), { behavior: 'immediate' }));
}

/**
 * For transitions nobody waits for (the runner reports the end of a run): a refusal reopens the
 * request instead of failing the message, which would close the runner's connection.
 */
export function continueOrReopen(
  ctx: AppContext,
  work: () => void,
  reopen: (error: AppError) => void,
): void {
  try {
    atomically(ctx, work);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    atomically(ctx, () => reopen(error));
  }
}

/** Comments of kind `answer` that did not lead to a follow-up run. */
export function voidedAnswers(ctx: AppContext, cardId: string): Set<string> {
  return new Set(
    ctx.repos.cardEvents
      .listByCard(cardId)
      .flatMap((e) => (e.type === ANSWER_REJECTED ? [String(e.payload.comment_id)] : [])),
  );
}

function explain(ctx: AppContext, run: Run, error: AppError, still: string): void {
  addComment(
    ctx,
    run.card_id,
    {
      body: `Der Lauf konnte nicht fortgesetzt werden: ${error.message} ${still}`,
      kind: 'comment',
    },
    'system',
  );
  followRun(ctx, run.card_id, run.id, 'waiting');
}

export function reopenQuestion(
  ctx: AppContext,
  run: Run,
  commentId: string,
  error: AppError,
): void {
  ctx.repos.cardEvents.create({
    card_id: run.card_id,
    type: ANSWER_REJECTED,
    actor: 'system',
    payload: { run_id: run.id, comment_id: commentId, code: error.code, message: error.message },
  });
  explain(ctx, run, error, 'Die Frage ist weiter offen, bitte erneut antworten.');
}

export function reopenApproval(
  ctx: AppContext,
  run: Run,
  approval: Approval,
  error: AppError,
): void {
  const reopened = ctx.repos.approvals.update(approval.id, {
    status: 'pending',
    note: null,
    decided_by: null,
    decided_at: null,
    expires_at: new Date(Date.now() + ttlHours(ctx) * 3_600_000).toISOString(),
  })!;
  ctx.repos.auditLog.create({
    actor: 'system',
    action: 'approval.reopened',
    target: approval.id,
    details: { run_id: run.id, code: error.code },
  });
  announce(ctx, 'requested', reopened);
  explain(ctx, run, error, 'Die Freigabe ist wieder offen.');
}
