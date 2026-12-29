/**
 * The one thing a person expects to do next with a card. The main button follows it everywhere, so
 * finished work is never started from scratch by the button that should lead to its review.
 */
import { isFinalStatus, type ColumnRole, type RunStatus } from '@runlane/shared';

export type NextStep =
  /** An agent works or waits; the footer offers to stop it. */
  | 'running'
  /** Never run: start. */
  | 'start'
  /** Cancelled, failed or put back into planning: start again. */
  | 'restart'
  /** Finished with a pull request: look at the changes. */
  | 'review'
  /** Finished on a branch without a pull request: the changes are under "Läufe". */
  | 'changes'
  /** Finished without code, or waiting for something only a person can do: tick it off. */
  | 'finish'
  /** The agent moved the work to other cards that are still open: go there. */
  | 'follow'
  | 'done';

export function nextStep(input: {
  role: ColumnRole | undefined;
  run?: { status: RunStatus; branch?: string | null } | undefined;
  pr?: { state?: string } | null | undefined;
  /** Cards of this task that are not done yet. */
  openFollowUps?: number;
}): NextStep {
  const { role, run, pr, openFollowUps = 0 } = input;
  if (run && !isFinalStatus(run.status)) return 'running';
  if (openFollowUps > 0 && run?.status === 'succeeded' && pr?.state !== 'open') return 'follow';
  if (role === 'done' || pr?.state === 'merged') return 'done';
  // Put back by a person: the card is planned again.
  const planned = role === 'backlog' || role === 'todo' || role === 'ready';
  if (run?.status === 'succeeded' && !planned) {
    if (pr?.state === 'open') return 'review';
    return run.branch ? 'changes' : 'finish';
  }
  if (run) return 'restart';
  if (role === 'review' && pr?.state === 'open') return 'review';
  return role === 'waiting' || role === 'review' ? 'finish' : 'start';
}
