import { allowsClosure } from '../automation/store.ts';
/** Cards follow their runs (PLAN 7.2). */
import type { ColumnRole, ProjectDefaults } from '@runlane/shared';
import { moveCard } from '../board/cards.ts';
import type { AppContext } from '../context.ts';

export type Movement = keyof NonNullable<ProjectDefaults['card_movement']>;

const DEFAULT_ROLES: Record<Movement, ColumnRole> = {
  started: 'running',
  waiting: 'waiting',
  pr_opened: 'review',
  done: 'done',
  failed: 'blocked',
};

/** Actor of everything a run does; column triggers ignore moves of a card by its own run. */
export const runActor = (runId: string) => `agent:${runId}`;

/** Whether the board has a column for this movement. */
export function hasColumnFor(ctx: AppContext, cardId: string, movement: Movement): boolean {
  const card = ctx.repos.cards.get(cardId)!;
  const project = ctx.repos.projects.get(card.project_id)!;
  const role = project.defaults.card_movement?.[movement] ?? DEFAULT_ROLES[movement];
  return ctx.repos.columns.listByProject(project.id).some((column) => column.role === role);
}

/** Without a column of the wanted role the card stays where it is. */
export function followRun(
  ctx: AppContext,
  cardId: string,
  runId: string,
  movement: Movement,
): void {
  const card = ctx.repos.cards.get(cardId);
  if (!card || card.archived || (movement === 'done' && !allowsClosure(ctx, cardId))) return;
  const project = ctx.repos.projects.get(card.project_id)!;
  const role = project.defaults.card_movement?.[movement] ?? DEFAULT_ROLES[movement];
  if (ctx.repos.columns.get(card.column_id)?.role === role) return;
  const target = ctx.repos.columns.listByProject(project.id).find((column) => column.role === role);
  if (target) moveCard(ctx, card.id, { column_id: target.id }, runActor(runId));
}
