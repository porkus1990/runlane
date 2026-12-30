/**
 * The column follows the state: "in progress" only holds cards an agent is working on. Only cards
 * of the standing order are moved, and never one the owner put aside.
 */
import { isFinalStatus, type Card } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { moveCard } from '../board/cards.ts';
import { followRun, runActor, type Movement } from '../runs/movement.ts';
import { owned } from './owner.ts';
import { active, getPolicy } from './store.ts';
import { cardState } from './work-state.ts';

/** A review that no agent works on any more asks nobody: its findings are on the reviewed card. */
function settleReviews(ctx: AppContext, card: Card) {
  for (const event of ctx.repos.cardEvents.listByCard(card.id)) {
    if (event.type !== 'review_requested') continue;
    const review = ctx.repos.cards.get(String(event.payload.review_card_id));
    const role = review && ctx.repos.columns.get(review.column_id)?.role;
    if (!review || !role || role === 'done') continue;
    const run = ctx.repos.runs.listByCard(review.id).at(-1);
    if (run && isFinalStatus(run.status)) followRun(ctx, review.id, run.id, 'done');
    else if (run?.status === 'queued' && role === 'running') {
      const back = ctx.repos.columns
        .listByProject(review.project_id)
        .find((c) => c.role === 'backlog');
      if (back) moveCard(ctx, review.id, { column_id: back.id }, runActor(run.id));
    }
  }
}

/** Reviews of ended orders are not looked at again by `placeCard`; once at the start is enough. */
export function settleEndedReviews(ctx: AppContext) {
  for (const m of ctx.repos.automation.list()) {
    const card = ctx.repos.cards.get(m.card_id);
    if (!card || card.archived || active(m.intent)) continue;
    if (owned(m, getPolicy(ctx, card.project_id))) settleReviews(ctx, card);
  }
}

export function placeCard(ctx: AppContext, orderId: string) {
  const m = ctx.repos.automation.get(orderId);
  const card = m && ctx.repos.cards.get(m.card_id);
  if (!m || !card || card.archived || m.intent.held) return;
  if (!owned(m, getPolicy(ctx, card.project_id))) return;
  settleReviews(ctx, card);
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
  // Neither at work nor waiting for the owner: back to the cards that start by themselves.
  if (role !== 'running' && role !== 'waiting' && role !== 'blocked') return;
  const columns = ctx.repos.columns.listByProject(card.project_id);
  const target = (['ready', 'todo', 'backlog'] as const)
    .map((wanted) => columns.find((c) => c.role === wanted))
    .find(Boolean);
  if (target) moveCard(ctx, card.id, { column_id: target.id }, runActor(run));
}
