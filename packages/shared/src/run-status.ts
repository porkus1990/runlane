export const RUN_STATUSES = [
  'queued',
  'claimed',
  'preparing',
  'running',
  'awaiting_approval',
  'needs_input',
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** State machine of a run (PLAN 5.6). Only the server changes the status. */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ['claimed', 'cancelled', 'failed'],
  claimed: ['preparing', 'failed', 'cancelled'],
  preparing: ['running', 'failed', 'cancelled', 'timed_out'],
  running: ['awaiting_approval', 'needs_input', 'succeeded', 'failed', 'cancelled', 'timed_out'],
  awaiting_approval: ['running', 'failed', 'cancelled', 'timed_out'],
  needs_input: ['running', 'failed', 'cancelled', 'timed_out'],
  succeeded: [],
  failed: [],
  cancelled: [],
  timed_out: [],
};

export function canTransition(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export function isFinalStatus(status: RunStatus): boolean {
  return RUN_TRANSITIONS[status].length === 0;
}
