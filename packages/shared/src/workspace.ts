import type { ColumnRole } from './entities/column.ts';
import type { RunStatus } from './entities/run.ts';
import type { CardState } from './work-state.ts';

export type QueueReason =
  | 'offline'
  | 'busy'
  | 'budget'
  | 'project_budget'
  | 'paused'
  | 'project_limit'
  | 'global_limit'
  | 'runner_busy'
  | 'external_check';

/** The run starts by itself as soon as another one ends: nothing for a person to decide. */
export function isCapacityWait(reason: QueueReason | undefined): boolean {
  return (
    reason === 'busy' ||
    reason === 'project_limit' ||
    reason === 'global_limit' ||
    reason === 'runner_busy'
  );
}

export interface WorkCard {
  causeKey?: string;
  /** The one state of a card with an order; the older fields stay for older clients. */
  state?: CardState;
  intentReason?: string;
  intentNextAt?: string;
  intentState?: string;
  id: string;
  project_id: string;
  title: string;
  ref: string;
  status: RunStatus | null;
  role: ColumnRole;
  pending: boolean;
  queueReason?: QueueReason;
  /** With `project_limit`: the running card of the same project that is in the way. */
  queueBlocker?: { ref: string; limit: number };
  scheduled: boolean;
  due_at?: string | null;
  blocked: boolean;
  accepted?: boolean;
  hint?: string | null;
  missingRunner?: boolean;
  missingBody: boolean;
  missingRepo: boolean;
  gmailPending?: boolean;
  /** With `failed`: the agent worked to the end but something is open; `hint` says what. */
  unfinished?: boolean;
  /** Set by the server for entries of the inbox ("needs you") and of the waiting list. */
  attention_kind?: AttentionKind;
  /** What the owner has to decide; `null` for waiting entries. */
  decision?: AttentionDecision | null;
}
export type AttentionKind =
  'question' | 'approval' | 'failed' | 'start' | 'review' | 'delivery' | 'waiting';
export type AttentionDecision =
  'answer' | 'decide' | 'retry' | 'complete' | 'unblock' | 'review' | 'confirm_delivery';
export function attention(
  c: WorkCard,
):
  | 'unstarted'
  | 'question'
  | 'approval'
  | 'failed'
  | 'review'
  | 'waiting'
  | 'blocked'
  | 'gmailDelivery'
  | null {
  if (c.gmailPending) return 'gmailDelivery';
  if (c.status === 'queued' && c.queueReason) return 'waiting';
  if (
    c.intentState === 'decision' &&
    !['question', 'approval', 'failed', 'cancelled'].includes(c.intentReason ?? '')
  )
    return 'unstarted';
  if (c.intentState === 'waiting' || c.intentState === 'paused' || c.intentState === 'review')
    return 'waiting';
  if (c.pending) return null;
  if (c.blocked) return 'unstarted';
  if (c.status === 'needs_input') return 'question';
  if (c.status === 'awaiting_approval') return 'approval';
  if (c.status && ['claimed', 'preparing', 'running', 'queued'].includes(c.status)) return null;
  if (c.role === 'done') return null;
  if (c.status === 'failed' || c.status === 'timed_out') return 'failed';
  if (c.role === 'review' || c.role === 'waiting' || c.role === 'blocked') return c.role;
  return null;
}

// Keep uncommon flags named. Positional fields are the same in every row.
export type WorkRow = [
  id: string,
  project: string,
  ref: string,
  title: string,
  role: ColumnRole,
  status: RunStatus | null,
  flags: Partial<Omit<WorkCard, 'id' | 'project_id' | 'ref' | 'title' | 'role' | 'status'>>,
];

export function packWork({
  id,
  project_id,
  ref,
  title,
  role,
  status,
  ...flags
}: WorkCard): WorkRow {
  return [
    id,
    project_id,
    ref,
    title,
    role,
    status,
    Object.fromEntries(Object.entries(flags).filter(([, v]) => v !== null && v !== false)),
  ];
}
export function unpackWork([id, project_id, ref, title, role, status, flags]: WorkRow): WorkCard {
  return {
    id,
    project_id,
    ref,
    title,
    role,
    status,
    pending: false,
    scheduled: false,
    blocked: false,
    accepted: false,
    hint: null,
    missingRunner: false,
    missingRepo: false,
    missingBody: false,
    ...flags,
  };
}
