import type { AutomationIntent, AutomationPolicy } from '@runlane/shared/automation';
import type { RunStatus } from '@runlane/shared';
import type { WorkReason } from '@runlane/shared/work-state';

export type Step = {
  state: AutomationIntent['state'];
  reason: WorkReason;
  effect?: 'enqueue' | 'verify' | 'merge' | 'close' | 'link';
};
export interface Inputs {
  policy: AutomationPolicy;
  stop: WorkReason | null;
  /** The owner put the card aside. */
  held?: boolean;
  unresolved: boolean;
  /** The agent itself said that the task is not done, and what is missing. */
  unfinished?: boolean;
  status: RunStatus | null;
  missing: WorkReason | null;
  dependencies: WorkReason | null;
  children: WorkReason | null;
  capacity: WorkReason | null;
  quality?: { action: 'done' | 'wait' | 'decision' | 'merge'; reason: WorkReason };
}
// No clock, storage or provider I/O. Preview and the live worker share the same ordering.
export function decide(x: Inputs): Step {
  const decision = evaluate(x);
  return x.policy.mode === 'observe' ? { state: 'observed', reason: decision.reason } : decision;
}
/**
 * A pause, or a card put aside, stops everything that would start something. It hides neither a
 * run, nor a question, nor finished work.
 */
function evaluate(x: Inputs): Step {
  if (x.policy.mode === 'off') return { state: 'decision', reason: 'policy_changed' };
  if (x.stop && x.stop !== 'paused') return { state: 'decision', reason: x.stop };
  const hold: WorkReason | null =
    x.stop === 'paused' || x.policy.paused ? 'paused' : x.held ? 'held' : null;
  const step = proceed(x);
  if (!hold) return step;
  const shown =
    step.state === 'running' ||
    (!!x.status && step.state === 'decision') ||
    step.effect === 'verify' ||
    step.effect === 'close';
  return shown ? step : { state: 'waiting', reason: hold };
}
function proceed(x: Inputs): Step {
  const decision = (reason: WorkReason): Step => ({ state: 'decision', reason });
  const wait = (reason: WorkReason): Step => ({ state: 'waiting', reason });
  if (x.status === 'needs_input') return decision('question');
  if (x.status === 'awaiting_approval') return decision('approval');
  if (x.status === 'queued') return { state: 'queued', reason: x.capacity ?? 'queued' };
  if (x.status && !['succeeded', 'cancelled', 'failed', 'timed_out'].includes(x.status))
    return { state: 'running', reason: 'running' };
  if (x.unfinished) return decision('open_points');
  if (x.unresolved) return decision('external_unknown');
  if (x.status && x.status !== 'succeeded')
    return decision(x.status === 'cancelled' ? 'cancelled' : 'failed');
  if (x.children) return x.children === 'children' ? wait(x.children) : decision(x.children);
  if (x.status === 'succeeded') {
    const q = x.quality;
    if (!q) return { state: 'review', reason: 'review_pending', effect: 'verify' };
    if (q.action === 'decision') return decision(q.reason);
    if (q.action === 'wait') return { state: 'review', reason: q.reason };
    if (q.action === 'merge')
      return x.policy.mode === 'auto'
        ? { state: 'review', reason: q.reason, effect: 'merge' }
        : decision('merge_forbidden');
    return { state: 'done', reason: q.reason, effect: 'close' };
  }
  if (x.missing) return decision(x.missing);
  if (x.dependencies)
    return x.dependencies === 'dependency' ? wait(x.dependencies) : decision(x.dependencies);
  if (x.capacity === 'budget') return wait('budget');
  return { state: 'queued', reason: x.capacity ?? 'queued', effect: 'enqueue' };
}
