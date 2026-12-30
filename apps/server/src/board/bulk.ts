/**
 * One change for several cards of a project. Every card goes through `updateCard` / `moveCard`, so
 * history and live updates are the same as for a single change. A bulk change never starts a run:
 * moves carry the reason `bulk`, which column triggers do not act on, and the two ways a run could
 * follow later are closed: a released dependency here, a one-off schedule that passed in `updateCard`.
 */
import { z } from 'zod';
import { cardPrioritySchema, idSchema, type Actor, type Card, type Project } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { openDependencies } from '../runs/ready.ts';
import { runService } from '../runs/service.ts';
import { TRIGGER_JOB } from '../runs/triggers.ts';
import { moveCard, updateCard } from './cards.ts';
import { addSystemComment } from './system-comments.ts';
import { cardRef } from './common.ts';

export const BULK_LIMIT = 200;

const label = z.string().trim().min(1).max(100);
export const bulkSchema = z.strictObject({
  ids: z.array(idSchema).min(1).max(BULK_LIMIT),
  action: z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('move'),
      column_id: idSchema,
      /** "Done" although an agent still works or a pull request is open. */
      confirm: z.boolean().optional(),
    }),
    z.strictObject({ type: z.literal('priority'), priority: cardPrioritySchema }),
    z.strictObject({ type: z.literal('add_label'), label }),
    z.strictObject({ type: z.literal('remove_label'), label }),
    z.strictObject({ type: z.literal('archive') }),
    z.strictObject({ type: z.literal('restore') }),
  ]),
});
type Action = z.infer<typeof bulkSchema>['action'];

export type BulkSkip = 'unchanged' | 'archived' | 'running' | 'confirm' | 'refused';
export interface BulkResult {
  id: string;
  ref: string;
  status: 'changed' | 'skipped';
  reason?: BulkSkip;
}

export function bulkChange(
  ctx: AppContext,
  project: Project,
  ids: string[],
  action: Action,
  actor: Actor,
): BulkResult[] {
  // Everything that concerns the whole request is checked before the first card changes.
  const cards = [...new Set(ids)].map((id) => {
    const card = ctx.repos.cards.get(id);
    if (!card || card.project_id !== project.id)
      throw new AppError(400, 'board.unknown_card', 'Nicht alle Karten gehören zum Projekt.');
    return card;
  });
  const target = action.type === 'move' ? ctx.repos.columns.get(action.column_id) : undefined;
  if (action.type === 'move' && target?.project_id !== project.id)
    throw new AppError(400, 'board.unknown_column', 'Diese Spalte gehört nicht zum Projekt.');

  const results = cards.map((card): BulkResult => {
    const result = { id: card.id, ref: cardRef(project, card) };
    let skip: BulkSkip | null;
    try {
      skip = apply(ctx, card, action, actor);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      skip = error.code === 'automation.confirm_complete' ? 'confirm' : 'refused';
    }
    return skip ? { ...result, status: 'skipped', reason: skip } : { ...result, status: 'changed' };
  });

  // Still in the same synchronous block, so no trigger has looked at these jobs yet.
  if (target?.role === 'done') {
    holdBack(ctx, new Set(results.filter((r) => r.status === 'changed').map((r) => r.id)));
  }
  return results;
}

/** Changes one card, or says why not. */
function apply(ctx: AppContext, card: Card, action: Action, actor: Actor): BulkSkip | null {
  if (action.type === 'restore') {
    if (!card.archived) return 'unchanged';
    updateCard(ctx, card.id, { archived: false }, actor);
    return null;
  }
  if (card.archived) return action.type === 'archive' ? 'unchanged' : 'archived';
  switch (action.type) {
    case 'move':
      if (card.column_id === action.column_id) return 'unchanged';
      moveCard(
        ctx,
        card.id,
        { column_id: action.column_id, ...(action.confirm ? { confirm: true } : {}) },
        actor,
        'bulk',
      );
      return null;
    case 'priority':
      if (card.priority === action.priority) return 'unchanged';
      updateCard(ctx, card.id, { priority: action.priority }, actor);
      return null;
    case 'add_label':
      if (card.labels.includes(action.label)) return 'unchanged';
      updateCard(ctx, card.id, { labels: [...card.labels, action.label] }, actor);
      return null;
    case 'remove_label':
      if (!card.labels.includes(action.label)) return 'unchanged';
      updateCard(ctx, card.id, { labels: card.labels.filter((l) => l !== action.label) }, actor);
      return null;
    case 'archive':
      if (runService(ctx).openRun(card.id)) return 'running';
      updateCard(ctx, card.id, { archived: true }, actor);
      // A start that was still waiting must not come back with "undo".
      for (const job of pendingStarts(ctx)) {
        if (job.payload['card_id'] === card.id) ctx.repos.jobs.delete(job.id);
      }
      return null;
  }
}

const pendingStarts = (ctx: AppContext) => ctx.repos.jobs.listByType(TRIGGER_JOB);

/** Cards that waited for the ones just finished keep waiting for a person. */
export function holdBack(
  ctx: AppContext,
  finished: ReadonlySet<string>,
  code: 'bulk.held' | 'sync.held' = 'bulk.held',
): void {
  for (const job of pendingStarts(ctx)) {
    const card = ctx.repos.cards.get(String(job.payload['card_id']));
    if (!card?.depends_on.some((id) => finished.has(id))) continue;
    if (openDependencies(ctx, card).length > 0) continue;
    ctx.repos.jobs.delete(job.id);
    addSystemComment(ctx, card.id, code);
  }
}
