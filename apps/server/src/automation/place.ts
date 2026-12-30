/**
 * The column follows the state: "in progress" only holds cards an agent is working on. Only cards
 * of the standing order are moved, and never one the owner put aside.
 */
import type { AppContext } from '../context.ts';
import { moveCard } from '../board/cards.ts';
import { followRun, runActor, type Movement } from '../runs/movement.ts';
import { owned } from './owner.ts';
import { getPolicy } from './store.ts';
import { cardState } from './work-state.ts';

export function placeCard(ctx: AppContext, orderId: string) {
  const m = ctx.repos.automation.get(orderId);
  const card = m && ctx.repos.cards.get(m.card_id);
  if (!m || !card || card.archived || m.intent.held) return;
  if (!owned(m, getPolicy(ctx, card.project_id))) return;
  const state = cardState(ctx, card, m);
  if (!state || state.id === 'done') return;
  const role = ctx.repos.columns.get(card.column_id)?.role;
  // Moved once per state, so that the owner can look at a card in another column.
  if (m.intent.placed === state.id && !(role === 'running' && state.id !== 'run')) return;
  ctx.repos.automation.update(m.id, { intent: { ...m.intent, placed: state.id } });
  const run = ctx.repos.runs.listByCard(card.id).at(-1)?.id ?? 'automation';
  const movements: Partial<Record<typeof state.id, Movement>> = {
    run: 'started',
    check: 'pr_opened',
    merge: 'pr_opened',
    ask: 'waiting',
    you: 'waiting',
  };
  const movement = movements[state.id] ?? (card.pr?.state === 'open' ? 'pr_opened' : null);
  if (movement) return followRun(ctx, card.id, run, movement);
  if (role !== 'running') return;
  const columns = ctx.repos.columns.listByProject(card.project_id);
  const target = (['ready', 'todo', 'backlog'] as const)
    .map((wanted) => columns.find((c) => c.role === wanted))
    .find(Boolean);
  if (target) moveCard(ctx, card.id, { column_id: target.id }, runActor(run));
}
