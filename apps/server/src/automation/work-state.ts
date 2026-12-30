/** Gathers what the one state of a card is made of (`@runlane/shared/work-state`). */
import type { Card, ColumnRole, Run } from '@runlane/shared';
import { workState, type CardState, type WorkStateInput } from '@runlane/shared/work-state';
import type { QueueReason } from '@runlane/shared/workspace';
import { permissions } from '../auth/access.ts';
import type { Auth } from '../auth/guard.ts';
import type { AppContext } from '../context.ts';
import { approvalsOfRun } from '../approvals/store.ts';
import { cardRef } from '../board/common.ts';
import { SHELL_TOOL, unresolved } from '../runs/external.ts';
import { resetOf, limitLock } from '../runs/limit-lock.ts';
import { decisionDetails } from './conventions.ts';
import { isOwner, type Mandate } from './store.ts';

export type Rights = WorkStateInput['rights'];
export const OWNER_RIGHTS: Rights = { owner: true, develop: true, review: true, answer: true };

/** The buttons the caller may use on the cards of a project. */
export function rightsIn(ctx: AppContext, auth: Auth | null, project: string): Rights {
  const readOnly = auth?.kind === 'token' && !auth.token.scopes.includes('api:write');
  const p = permissions(ctx, auth, project).permissions;
  const admin = !readOnly && p.admin;
  return {
    // The commands of the automation need a person who is signed in.
    owner: admin && auth?.kind === 'session',
    develop: !readOnly && p.edit,
    review: !readOnly && p.review,
    answer: admin,
  };
}

/** The same for one card: whoever is responsible for its question may answer it. */
export function rightsOn(
  ctx: AppContext,
  auth: Auth | null,
  card: Card,
  rights = rightsIn(ctx, auth, card.project_id),
): Rights {
  if (rights.answer || auth?.kind !== 'session') return rights;
  return { ...rights, answer: decisionDetails(ctx, card)?.responsible === 'user:' + auth.user.id };
}

function cancelledBy(ctx: AppContext, run: Run): WorkStateInput['cancelledBy'] {
  if (run.status !== 'cancelled') return null;
  const actor = ctx.repos.runEvents
    .listByRun(run.id)
    .findLast((e) => e.type === 'status' && e.payload.status === 'cancelled')?.payload.reason;
  if (typeof actor !== 'string' || !actor.startsWith('user:')) return 'system';
  return isOwner(ctx, actor as `user:${string}`) ? 'owner' : 'person';
}

function approvalOf(ctx: AppContext, run: Run): WorkStateInput['approval'] {
  if (run.status !== 'awaiting_approval') return null;
  const last = approvalsOfRun(ctx, run.id).at(-1);
  return last?.status === 'expired' ? 'expired' : 'pending';
}

/** The pull request can be merged by Runlane's button. */
function mergeable(ctx: AppContext, card: Card) {
  if (card.pr?.state !== 'open' || ['failure', 'pending'].includes(card.pr.checks)) return false;
  return ctx.repos.projectRepos
    .listByProject(card.project_id)
    .some(
      (r) =>
        r.provider === 'github' &&
        card.pr!.url.toLowerCase().includes(`/${r.owner}/${r.name}/pull/`.toLowerCase()),
    );
}

export function cardState(
  ctx: AppContext,
  card: Card,
  m: Mandate | undefined,
  rights: Rights = OWNER_RIGHTS,
  queueReason?: QueueReason,
): CardState | null {
  if (!m) return null;
  const run = ctx.repos.runs.listByCard(card.id).at(-1);
  const role: ColumnRole = ctx.repos.columns.get(card.column_id)?.role ?? 'custom';
  const calls = unresolved(ctx.repos.cardEvents.externals(card.id)).filter(
    (e) => e.payload.tool !== SHELL_TOOL,
  );
  const state = workState({
    order: m.intent,
    run: run ?? null,
    cancelledBy: run ? cancelledBy(ctx, run) : null,
    queueReason: queueReason ?? null,
    pr: card.pr ? { state: card.pr.state, mergeable: mergeable(ctx, card) } : null,
    role,
    approval: run ? approvalOf(ctx, run) : null,
    pluginPending: calls.length > 0,
    pluginFinal: calls[0]?.payload.tool === 'gmail.send',
    ownRules: m.origin === 'plan' || !!m.intent.series,
    rights,
  });
  if (!state) return null;
  const extra: CardState = { ...state };
  if (state.id === 'limit' && run) {
    const parent = run.parent_run_id ? ctx.repos.runs.get(run.parent_run_id) : undefined;
    const until =
      limitLock(ctx, run)?.until ??
      (parent?.exit_reason === 'usage_limit' ? resetOf(ctx, parent) : null);
    if (until) extra.until = new Date(until).toISOString();
  }
  if (state.code === 'changed' && m.intent.changed_by) extra.by = m.intent.changed_by;
  if (state.code === 'dependency') {
    const other = card.depends_on
      .map((id) => ctx.repos.cards.get(id))
      .find((c) => c && ctx.repos.columns.get(c.column_id)?.role !== 'done');
    const project = other && ctx.repos.projects.get(other.project_id);
    if (other && project) extra.waitsFor = cardRef(project, other);
  }
  if (state.code === 'open_points' && run?.result?.missing) extra.detail = run.result.missing;
  return extra;
}

/** The state of a card without an order that the standing order takes by itself. */
export const upcomingState = (held: 'queued' | 'paused'): CardState => ({
  id: held === 'paused' ? 'hold' : 'wait',
  code: held,
  primary: null,
  secondary: [],
  needsYou: false,
});
