/**
 * The one state of a card with an order. Column, label, sentence, buttons, inbox and notice are all
 * derived from it. Pure: no clock, no storage. It returns codes only; the words live in the i18n
 * files.
 */
import type { ColumnRole } from './entities/column.ts';
import type { RunStatus } from './entities/run.ts';
import type { QueueReason } from './workspace.ts';

export type WorkStateId =
  'run' | 'wait' | 'limit' | 'hold' | 'check' | 'merge' | 'ask' | 'you' | 'done';

export type WorkAction =
  | 'view_run'
  | 'cancel'
  | 'stop'
  | 'view_pr'
  | 'open_pr'
  | 'view_changes'
  | 'merge'
  | 'continue'
  | 'complete'
  | 'answer'
  | 'let_decide'
  | 'decide'
  | 'resume_approval'
  | 'confirm_performed'
  | 'confirm_not_performed';

/** Where each reason an order can carry belongs. A new reason needs a row here to type-check. */
export const WORK_REASONS = {
  // Waiting for a free place: goes on by itself.
  queued: 'wait',
  busy: 'wait',
  project_limit: 'wait',
  global_limit: 'wait',
  runner_busy: 'wait',
  classification_running: 'wait',
  offline: 'wait',
  running: 'wait',
  usage_limit: 'limit',
  // Held back on purpose.
  paused: 'hold',
  plan_paused: 'hold',
  scheduled: 'hold',
  series: 'hold',
  dependency: 'hold',
  children: 'hold',
  project_budget: 'hold',
  budget: 'hold',
  handoff: 'hold',
  plan_handoff: 'hold',
  held: 'hold',
  review_pending: 'check',
  checks_pending: 'check',
  merge_ready: 'check',
  // Finished work that only waits for the merge.
  merge_yours: 'merge',
  pr_ready: 'merge',
  merge_forbidden: 'merge',
  tests_missing: 'merge',
  findings_open: 'merge',
  unreviewed: 'merge',
  question: 'ask',
  approval: 'ask',
  // A person is needed.
  open_points: 'you',
  criteria_open: 'you',
  review_findings: 'you',
  tests_failed: 'you',
  checks_failed: 'you',
  merge_conflict: 'you',
  merge_unverified: 'you',
  merge_failed: 'you',
  pr_changed: 'you',
  pr_closed: 'you',
  pr_missing: 'you',
  result_missing: 'you',
  missing_fields: 'you',
  repository: 'you',
  scope: 'you',
  configuration: 'you',
  dependency_missing: 'you',
  missed: 'you',
  expired: 'you',
  source_changed: 'you',
  changed: 'you',
  policy_changed: 'you',
  revoked: 'you',
  stopped: 'you',
  cancelled: 'you',
  failed: 'you',
  external_unknown: 'you',
  run_limit: 'you',
  child_limit: 'you',
  review_required: 'you',
  release_missing: 'you',
  release_unhealthy: 'you',
  classification_review: 'you',
  classification_conflict: 'you',
  classification_unclear: 'you',
  classification_budget: 'you',
  agent_login: 'you',
  disk_full: 'you',
  tools_missing: 'you',
  access_missing: 'you',
  order_budget: 'you',
  costs: 'you',
  // Done.
  merged: 'done',
  released: 'done',
  result_confirmed: 'done',
  completed: 'done',
  // Not a state of the card: a preview, or an order that rests.
  observing: null,
  switched_off: null,
} as const satisfies Record<string, WorkStateId | null>;

export type WorkReason = keyof typeof WORK_REASONS;

/** Every `exit_reason` of a run that has a sentence of its own. */
export const EXIT_REASONS = [
  'agent_error',
  'agent_login_missing',
  'answered',
  'api_error',
  'approval_level_unsupported',
  'auth_failed',
  'auth_required',
  'authentication_failed',
  'automation.stale',
  'budget_exceeded',
  'cancel_failed',
  'cancelled',
  'costs.reservation_expired',
  'costs.stale',
  'decided',
  'execution.profile_changed',
  'execution_error',
  'executor_error',
  'external_unknown',
  'interrupted',
  'interrupted_by_shutdown',
  'max_turns',
  'merge_conflict',
  'missing_tools',
  'models.ineligible',
  'network_error',
  'new_project_repo_missing',
  'no_result',
  'not_completed',
  'not_trusted',
  'outbox_failed',
  'parked_expired',
  'prepare_failed',
  'publish_failed',
  'rate_limited',
  'rejected',
  'repo_path_missing',
  'restore.reconciled',
  'resume_failed',
  'run_not_found',
  'runner_configuration',
  'runner_disk_low',
  'runner_lost',
  'runner_restarted',
  'runner_stopped',
  'secret_unavailable',
  'self_fenced',
  'shell_lock_unsupported',
  'spawn_failed',
  'stop_unconfirmed',
  'terminal_closed',
  'terminal_start_failed',
  'timed_out',
  'tokens_exceeded',
  'turns_exceeded',
  'usage_limit',
] as const;

const exitCode = (reason: string) => 'exit_' + reason.replaceAll('.', '_');

/** All codes `workState` can return, each with a label and a sentence in every language. */
export const WORK_CODES: readonly string[] = [
  ...Object.entries(WORK_REASONS)
    .filter(([, id]) => id !== null)
    .map(([code]) => code),
  'approval_expired',
  ...EXIT_REASONS.map(exitCode),
  'exit_unknown',
];

export interface WorkStateInput {
  order: {
    state: string;
    reason: string;
    /** The owner put the card aside. */
    held?: boolean | undefined;
  } | null;
  /** The latest run of the card. */
  run: { status: RunStatus; exit_reason: string | null } | null;
  /** Who stopped a cancelled run. */
  cancelledBy: 'owner' | 'person' | 'system' | null;
  queueReason: QueueReason | null;
  pr: {
    state: 'open' | 'merged' | 'closed';
    /** Runlane can merge it (GitHub) and its checks do not forbid it. */
    mergeable: boolean;
  } | null;
  role: ColumnRole;
  approval: 'pending' | 'expired' | null;
  /** A call of a plugin, such as a sent message, has no known outcome. */
  pluginPending: boolean;
  /** That call is final once made, such as a sent mail: "not performed" cannot be confirmed. */
  pluginFinal?: boolean;
  /** A step of a plan or a series keeps its own rules: no "continue", "complete", "let decide". */
  ownRules?: boolean;
  rights: {
    owner: boolean;
    develop: boolean;
    review: boolean;
    /** May answer the open question. */
    answer: boolean;
  };
}

export interface WorkState {
  id: WorkStateId;
  code: string;
  primary: WorkAction | null;
  secondary: WorkAction[];
  needsYou: boolean;
}

/** The state as the server sends it: with what a sentence may need. */
export interface CardState extends WorkState {
  /** `limit`: when the provider lets the model go on again. */
  until?: string;
  /** `changed`: who changed the task. */
  by?: string;
  /** `dependency`: the card that is waited for. */
  waitsFor?: string;
  /** `open_points`: what the agent says is missing. */
  detail?: string;
}

const WORKING: readonly RunStatus[] = ['claimed', 'preparing', 'running'];
const OWNED_ACTIONS: readonly WorkAction[] = ['continue', 'complete', 'let_decide'];
const NEEDS_YOU: readonly WorkStateId[] = ['merge', 'ask', 'you'];

function reasonOf(reason: string): WorkReason {
  return Object.hasOwn(WORK_REASONS, reason) ? (reason as WorkReason) : 'configuration';
}

/** Precedence: done, run, ask, you/merge, limit, hold, wait, check. */
function classify(input: WorkStateInput): { id: WorkStateId; code: string } | null {
  const { order, run, pr } = input;
  if (!order || order.state === 'observed') return null;
  if (order.reason === 'switched_off' || order.reason === 'observing') return null;
  const at = (reason: WorkReason) => ({ id: WORK_REASONS[reason]!, code: reason });
  if (order.state === 'done') {
    // An open pull request is never "done" for the owner.
    if (order.reason === 'pr_ready' && pr?.state === 'open') return at('pr_ready');
    // Taken out of "done" again: the order says nothing about the card any more.
    if (input.role !== 'done') return null;
    const reason = reasonOf(order.reason);
    return WORK_REASONS[reason] === 'done' ? at(reason) : at('result_confirmed');
  }
  if (run && WORKING.includes(run.status)) return { id: 'run', code: 'running' };
  if (run?.status === 'needs_input') return at('question');
  if (run?.status === 'awaiting_approval')
    return input.approval === 'expired' ? { id: 'ask', code: 'approval_expired' } : at('approval');
  if (order.state === 'revoked')
    // Stopped by the owner: theirs to decide as long as the card is open.
    return input.role === 'done' ? null : at('stopped');
  let reason = reasonOf(order.reason);
  const final = !!run && run.status !== 'queued';
  if (input.pluginPending && final && ['failed', 'external_unknown', 'cancelled'].includes(reason))
    return at('external_unknown');
  if (run?.status === 'queued' && WORK_REASONS[reason] !== 'you') {
    const queue = input.queueReason;
    if (queue === 'external_check') return at('external_unknown');
    if (reason !== 'usage_limit' && queue) reason = queue;
  }
  // Without a run that works, nothing is "running" and no question is open.
  if (reason === 'running' || reason === 'question' || reason === 'approval') reason = 'queued';
  if (reason === 'cancelled' && input.cancelledBy === 'owner') return at('stopped');
  if (reason === 'failed' || reason === 'cancelled' || reason === 'external_unknown') {
    if (!run) return at(reason);
    const exit = run.status === 'timed_out' ? 'timed_out' : run.exit_reason;
    if (!exit) return at(reason === 'external_unknown' ? 'failed' : reason);
    return {
      id: 'you',
      code: (EXIT_REASONS as readonly string[]).includes(exit) ? exitCode(exit) : 'exit_unknown',
    };
  }
  const id = WORK_REASONS[reason];
  return id ? { id, code: reason } : null;
}

function buttons(
  id: WorkStateId,
  code: string,
  input: WorkStateInput,
): [WorkAction | null, ...WorkAction[]] {
  const open = input.pr?.state === 'open';
  const merge = open && input.pr!.mergeable && input.rights.owner;
  switch (id) {
    case 'run':
      return ['view_run', 'cancel'];
    case 'wait':
    case 'limit':
      return [null, 'stop'];
    case 'hold':
      return code === 'held' ? [null, 'continue', 'stop'] : [null, 'stop'];
    case 'check':
      return [
        null,
        ...(open ? (['view_pr'] as const) : []),
        ...(merge ? (['merge'] as const) : []),
      ];
    case 'merge':
      return [
        merge ? 'merge' : open ? 'open_pr' : null,
        ...(open ? (['view_changes'] as const) : []),
        'continue',
        'complete',
      ];
    case 'ask':
      if (code === 'question') return ['answer', 'let_decide'];
      return [code === 'approval_expired' ? 'resume_approval' : 'decide'];
    case 'you':
      if (code === 'external_unknown')
        return input.pluginFinal
          ? ['confirm_performed']
          : ['confirm_performed', 'confirm_not_performed'];
      // A red pull request cannot be merged; the agent has to go on.
      if (code === 'checks_failed') return ['continue', 'complete'];
      // Only the rules of the project can prolong the permission.
      if (code === 'expired') return ['complete'];
      return ['complete', 'continue', ...(merge ? (['merge'] as const) : [])];
    case 'done':
      return [null];
  }
}

/** Members see the same state, but only the buttons they may use anyway. */
function allowed(action: WorkAction, rights: WorkStateInput['rights']): boolean {
  if (rights.owner) return true;
  if (action === 'view_run' || action === 'view_pr' || action === 'open_pr') return true;
  if (action === 'view_changes') return true;
  if (action === 'cancel') return rights.develop;
  if (action === 'decide' || action === 'resume_approval') return rights.review;
  if (action === 'answer') return rights.answer;
  return false;
}

export function workState(input: WorkStateInput): WorkState | null {
  const found = classify(input);
  if (!found) return null;
  const { id, code } = found;
  let [primary, ...secondary] = buttons(id, code, input);
  // After the merge there is nothing left to go on with in this branch.
  if (input.pr?.state === 'merged') secondary = secondary.filter((action) => action !== 'continue');
  if (input.ownRules) {
    if (primary && OWNED_ACTIONS.includes(primary)) primary = null;
    secondary = secondary.filter((action) => !OWNED_ACTIONS.includes(action));
    // Ending the order is what is left for a person to do here.
    if (id === 'you' && !primary && code !== 'stopped') secondary.push('stop');
  }
  return {
    id,
    code,
    primary: primary && allowed(primary, input.rights) ? primary : null,
    secondary: secondary.filter((action) => allowed(action, input.rights)),
    needsYou: NEEDS_YOU.includes(id),
  };
}
