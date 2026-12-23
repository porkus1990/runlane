/** Reading the state of runs, and the lease of their job. */
import type { AppContext } from '../context.ts';
import { ASKED, LEASE_MS, NO_SHELL_KINDS } from './common.ts';
import { isFinalStatus, type ApprovalLevel, type JsonRecord, type Run } from '@runlane/shared';
import { approvalLevel } from '../approvals/store.ts';
import { notFound } from '../errors.ts';
import { isStaleEpoch } from '../runners/fencing.ts';
import { runActor } from './movement.ts';
import { voidedAnswers } from './transitions.ts';

export function getRun(ctx: AppContext, runId: string): Run {
  const run = ctx.repos.runs.get(runId);
  if (!run) throw notFound();
  return run;
}

/** The queued or working run of a card, if any. */
export function openRunOf(ctx: AppContext, cardId: string): Run | undefined {
  return ctx.repos.runs.listByCard(cardId).find((run) => !isFinalStatus(run.status));
}

/**
 * The run if it belongs to this runner. With `epoch` (every report that changes something) a
 * report of an outdated assignment is refused as well (HL-2).
 */
export function ownRun(
  ctx: AppContext,
  runnerId: string,
  runId: string,
  fence?: { epoch?: number | undefined },
): Run | undefined {
  const run = ctx.repos.runs.get(runId);
  if (run?.runner_id !== runnerId) return undefined;
  if (fence && isStaleEpoch(run.epoch, fence.epoch)) return undefined;
  return run;
}

/** The level a working run was queued with. */
export function levelOf(ctx: AppContext, run: Run): ApprovalLevel {
  const stored = ctx.repos.jobs.findByRun(run.id)?.payload.approval_level;
  if (stored) return stored as ApprovalLevel;
  const card = ctx.repos.cards.get(run.card_id)!;
  return approvalLevel(card, ctx.repos.projects.get(card.project_id)!);
}

/**
 * Waiting for an answer or a decision with no agent running: needs no runner and counts against
 * no limit.
 */
export function isParked(ctx: AppContext, run: Run): boolean {
  return (
    (run.status === 'needs_input' || run.status === 'awaiting_approval') &&
    !ctx.repos.jobs.findByRun(run.id)
  );
}

/** The statuses since the last `ask_user` of a run, `null` if it never asked. */
function sinceAsked(ctx: AppContext, runId: string): JsonRecord[] | null {
  const statuses = ctx.repos.runEvents
    .listByRun(runId)
    .flatMap((e) => (e.type === 'status' ? [e.payload] : []));
  const at = statuses.findLastIndex((payload) => payload.reason === ASKED);
  return at < 0 ? null : statuses.slice(at + 1);
}

/** Asked, and the agent has not gone on working since. */
export function openQuestion(ctx: AppContext, runId: string): boolean {
  return sinceAsked(ctx, runId)?.every((payload) => payload.status !== 'running') ?? false;
}

/**
 * A visible run (AP 5.1) stays open after the question and reports `needs_input` itself; it
 * takes the answer as input. A headless agent ends instead.
 */
export function waitsForInput(ctx: AppContext, runId: string): boolean {
  return sinceAsked(ctx, runId)?.some((payload) => payload.status === 'needs_input') ?? false;
}

/** Question and answer of a run, as far as there are any. */
export function dialogOf(
  ctx: AppContext,
  run: Run,
): { question: string; answer: string | null; answerId: string | null } {
  const comments = ctx.repos.cardComments.listByCard(run.card_id);
  const at = comments.findLastIndex((c) => c.kind === 'question' && c.author === runActor(run.id));
  const voided = voidedAnswers(ctx, run.card_id);
  const answer = comments.slice(at + 1).find((c) => c.kind === 'answer' && !voided.has(c.id));
  return {
    question: comments[at]?.body ?? '',
    answer: answer?.body ?? null,
    answerId: answer?.id ?? null,
  };
}

export function shellLocked(ctx: AppContext, run: Run): boolean {
  const card = ctx.repos.cards.get(run.card_id)!;
  return (
    NO_SHELL_KINDS.includes(card.kind) ||
    ctx.repos.jobs.findByRun(run.id)?.payload.execution_shell_locked === true
  );
}

export function renewLease(
  ctx: AppContext,
  runId: string,
  claimed = false,
  now = Date.now(),
): void {
  const job = ctx.repos.jobs.findByRun(runId);
  if (!job) return;
  ctx.repos.jobs.update(job.id, {
    lease_until: new Date(now + LEASE_MS).toISOString(),
    ...(claimed ? { attempts: job.attempts + 1 } : {}),
  });
}
