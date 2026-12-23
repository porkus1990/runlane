/**
 * Where the gateway asks for approvals. AP 3.1 implements it; without a requester every call that
 * needs one is rejected.
 */
import type { ToolEffect } from '@runlane/shared';

export interface ApprovalRequest {
  run_id: string;
  card_id: string | null;
  plugin_id: string;
  tool: string;
  effect: ToolEffect;
  /** How to render it: `email`, `event`, `diff`, `json`; `null` means `json`. */
  preview: string | null;
  /** The concrete call, e.g. recipient, subject and text of a mail. */
  input: Record<string, unknown>;
  binding?: string;
}

export interface ApprovalAnswer {
  /** `pending`: the human has not decided; the agent ends its turn and is started again. */
  decision: 'approved' | 'rejected' | 'expired' | 'pending';
  approval_id?: string;
  note?: string | null;
  /** The call that was approved; differs from the request if the human changed it. */
  input?: Record<string, unknown>;
  /** `callHash` of what was approved. Without a matching hash nothing runs. */
  hash?: string;
}

/** An approved call that is now executed exactly as it was shown. */
export interface ApprovedCall extends ApprovalAnswer {
  plugin_id?: string;
  tool?: string;
}

export interface ApprovalRequester {
  request(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer>;
  /** Hands out an approval once, for `freigabe_ausfuehren`. */
  take?(approvalId: string, signal: AbortSignal): Promise<ApprovedCall>;
}

/** In the answer to the agent; the runner recognises it and does not publish the run yet. */
export const PENDING_MARKER = 'RUNLANE_APPROVAL_PENDING';
/** Marker of the Werkbank era; the runner still recognises it. */
export const LEGACY_PENDING_MARKER = 'WERKBANK_APPROVAL_PENDING';
/** The gateway tool that runs an approved call. */
export const EXECUTE_TOOL = 'freigabe_ausfuehren';
