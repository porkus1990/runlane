/**
 * What the run service and the approval service both need: the approvals of a run and of the runs
 * it continues, the level of a run, the lifetime of a request, and the events for the UI and for
 * notifications (AP 3.5).
 */
import { z } from 'zod';
import type { Approval, ApprovalLevel, Card, Project, Run } from '@werkbank/shared';
import { cardRef } from '../board/common.ts';
import type { AppContext } from '../context.ts';

/** `exit_reason` of runs that were continued by a new one; grants travel along this chain. */
export const CONTINUED = ['answered', 'decided'];

export const TTL_KEY = 'approval_ttl_hours';
export const DEFAULT_TTL_HOURS = 24;
export const ttlSchema = z.number().int().min(1).max(720);

export function ttlHours(ctx: AppContext): number {
  const stored = ctx.repos.settings.list().find((s) => s.key === TTL_KEY)?.value;
  const parsed = ttlSchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_TTL_HOURS;
}

/** Card before column trigger before project before `external` (PLAN 7.4). */
export function approvalLevel(
  card: Card,
  project: Project,
  trigger?: ApprovalLevel,
): ApprovalLevel {
  return (
    card.agent_config.approval_level ?? trigger ?? project.defaults.approval_level ?? 'external'
  );
}

/** Approvals of a run, oldest first. */
export function approvalsOfRun(ctx: AppContext, runId: string): Approval[] {
  return ctx.repos.approvals
    .list()
    .filter((a) => a.run_id === runId)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Approvals of a run and of the runs whose work it directly continues. */
export function approvalsOfChain(ctx: AppContext, run: Run): Approval[] {
  const found = approvalsOfRun(ctx, run.id);
  let parent = run.parent_run_id ? ctx.repos.runs.get(run.parent_run_id) : undefined;
  while (parent && CONTINUED.includes(parent.exit_reason ?? '')) {
    found.push(...approvalsOfRun(ctx, parent.id));
    parent = parent.parent_run_id ? ctx.repos.runs.get(parent.parent_run_id) : undefined;
  }
  return found;
}

export const planApproved = (ctx: AppContext, run: Run): boolean =>
  approvalsOfChain(ctx, run).some((a) => a.kind === 'plan' && a.status === 'approved');

export interface ApprovalNotice {
  type: 'requested' | 'decided' | 'expired';
  approval: Approval;
  card_ref: string;
  card_title: string;
  /** Path of the approval in the web app, for links in notifications. */
  path: string;
}

type Listener = (notice: ApprovalNotice) => void;
const listeners = new WeakMap<AppContext, Set<Listener>>();

/** For notifications (AP 3.5): called for every new, decided and expired approval. */
export function onApproval(ctx: AppContext, listener: Listener): () => void {
  let set = listeners.get(ctx);
  if (!set) listeners.set(ctx, (set = new Set()));
  set.add(listener);
  return () => void set.delete(listener);
}

/** `approval.<type>` on the global event stream, and the listeners of `onApproval`. */
export function announce(ctx: AppContext, type: ApprovalNotice['type'], approval: Approval): void {
  const card = ctx.repos.cards.get(approval.card_id);
  if (!card) return;
  const project = ctx.repos.projects.get(card.project_id)!;
  const notice: ApprovalNotice = {
    type,
    approval,
    card_ref: cardRef(project, card),
    card_title: card.title,
    path: `/approvals/${approval.id}`,
  };
  ctx.events.publish({
    type: `approval.${type}`,
    project_id: project.id,
    data: { approval_id: approval.id, card_ref: notice.card_ref, status: approval.status },
  });
  for (const listener of listeners.get(ctx) ?? []) {
    try {
      listener(notice);
    } catch {
      // A broken notification channel must not hold up the run.
    }
  }
}
