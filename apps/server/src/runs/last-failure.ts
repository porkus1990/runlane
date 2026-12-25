/** What stopped the latest ended run of a card, also while its repeat is waiting. */
import { isFinalStatus, type Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';

const MAX_MESSAGE = 200;

export interface LastFailure {
  attempt: number;
  exit_reason: string;
  /** The runner's words where the reason alone says nothing; part of the run log anyway. */
  message?: string;
  /** Code and parameters of `message`, if Runlane wrote it itself. */
  code?: string;
  params?: unknown;
}

/** `runs` oldest first. */
export function lastFailure(ctx: AppContext, runs: readonly Run[]): LastFailure | null {
  const ended = runs.findLast((run) => isFinalStatus(run.status));
  if (!ended?.exit_reason || !['failed', 'timed_out'].includes(ended.status)) return null;
  const { attempt, exit_reason } = ended;
  const error =
    exit_reason === 'prepare_failed' ? ctx.repos.runEvents.lastError(ended.id) : undefined;
  if (!error?.message) return { attempt, exit_reason };
  const { message, code, params } = error;
  return {
    attempt,
    exit_reason,
    message: message.slice(0, MAX_MESSAGE),
    ...(code ? { code, params } : {}),
  };
}
