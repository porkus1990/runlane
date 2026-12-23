/**
 * The seam between the runner connections (AP 2.2) and the run service (AP 2.1): queue, state
 * machine and limits live behind this interface; sockets and protocol in `hub.ts`.
 *
 * Rules for implementations:
 * - A method that rejects means "try again": the connection is closed and the runner repeats the
 *   message. For messages that will never be accepted (unknown run, foreign runner) just return.
 * - `event`, `workspace` and `finished` can arrive more than once; be idempotent. Events of a run
 *   are identified by `seq`.
 * - Check that the run belongs to `runnerId`.
 */
import type { Runner } from '@runlane/shared';
import type { Message, WireToRunner, WireToServer } from '@runlane/runner-core';

export type Assignment = Omit<Message<WireToRunner, 'assign'>, 'type'>;
export type RunEventMessage = Message<WireToServer, 'event'>;
export type RunFinishedMessage = Message<WireToServer, 'finished'>;
export type RunWorkspaceMessage = Message<WireToServer, 'workspace'>;
export type RunArtifactMessage = Message<WireToServer, 'artifact'>;

export interface Dispatcher {
  /**
   * Next run for this runner (matching `capabilities` and `agent_config.runner_selector`), marked
   * `claimed` in the same step, or `null`. Call `hub.wake()` when new work is queued. If the
   * assignment does not arrive, `reconcile` or `runnerLost` will report the run as not running.
   */
  claim(runner: Runner): Promise<Assignment | null>;
  workspace(runnerId: string, message: RunWorkspaceMessage): Promise<void>;
  /** Status changes arrive as `status` events. Secrets are already redacted. */
  event(runnerId: string, message: RunEventMessage): Promise<void>;
  artifact(runnerId: string, message: RunArtifactMessage): Promise<void>;
  finished(runnerId: string, message: RunFinishedMessage): Promise<void>;
  /**
   * After a (re)connect. Unfinished runs of this runner that it does not report are lost; reported
   * runs the server no longer wants (cancelled, unknown, given up) are returned in `cancel`.
   */
  reconcile(runnerId: string, runningRuns: string[]): Promise<{ cancel: string[] }>;
  /**
   * Silent for more than 90 s: mark its runs as disconnected (P4-2). Dispatchers without this are
   * told `runnerLost` right away.
   */
  runnerSilent?(runnerId: string): Promise<void>;
  /** Give up the runs of this runner: fail them with `runner_lost`. */
  runnerLost(runnerId: string): Promise<void>;
}

/** Used until a run service registers itself: there is never any work. */
export const idleDispatcher: Dispatcher = {
  claim: async () => null,
  workspace: async () => {},
  event: async () => {},
  artifact: async () => {},
  finished: async () => {},
  reconcile: async (_runnerId, runningRuns) => ({ cancel: runningRuns }),
  runnerLost: async () => {},
};
