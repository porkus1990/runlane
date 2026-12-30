import { allowsClosure } from '../automation/store.ts';
/**
 * Cards an agent created while working on another one. As long as such a part of the task is open,
 * the first card is not done: what was asked for has only been moved, not carried out.
 */
import { cardRef } from '../board/common.ts';
import { moveCard } from '../board/cards.ts';
import { addSystemComment } from '../board/system-comments.ts';
import type { AppContext } from '../context.ts';

/** Event of the first card, for every card its run created. */
export const FOLLOW_UP = 'follow_up_created';

/** The card whose run created `cardId`. */
export function originOf(ctx: AppContext, cardId: string) {
  const created = ctx.repos.cardEvents.listByCard(cardId).find((e) => e.type === 'created');
  if (!created?.actor.startsWith('agent:')) return null;
  const run = ctx.repos.runs.get(created.actor.slice('agent:'.length));
  return run && run.card_id !== cardId ? ctx.repos.cards.get(run.card_id) : null;
}

/** Parts of the task of `cardId` that became cards of their own, oldest first. */
export function followUps(ctx: AppContext, cardId: string) {
  const card = ctx.repos.cards.get(cardId);
  const runs = ctx.repos.runs.listByCard(cardId);
  if (!card || runs.length === 0) return [];
  const ids = ctx.repos.cards.createdBy(
    card.project_id,
    runs.map((run) => `agent:${run.id}`),
  );
  if (ids.length === 0) return [];
  // A side observation is a card of its own and keeps nobody waiting.
  const aside = new Set(
    ctx.repos.cardEvents
      .listByCard(cardId)
      .flatMap((e) =>
        e.type === FOLLOW_UP && e.payload.part_of_task === false ? [e.payload.card_id] : [],
      ),
  );
  // A card that waits for this one comes after it; waiting for each other would never end.
  for (const later of ctx.repos.cards.related(card.project_id, { dependsOn: cardId }))
    aside.add(later.id);
  return ctx.repos.cards
    .related(card.project_id, { ids: ids.filter((id) => !aside.has(id)) })
    .sort((a, b) => a.number - b.number);
}

export const openFollowUps = (ctx: AppContext, cardId: string) =>
  followUps(ctx, cardId).filter((c) => c.role !== 'done' && !c.archived);

/** The last open part is done: the card it came from is done as well. */
export function settleOrigin(ctx: AppContext, cardId: string, columnId: string): void {
  if (ctx.repos.columns.get(columnId)?.role !== 'done') return;
  const origin = originOf(ctx, cardId);
  if (!origin || origin.archived || !allowsClosure(ctx, origin.id)) return;
  if (ctx.repos.columns.get(origin.column_id)?.role !== 'waiting') return;
  const last = ctx.repos.runs.listByCard(origin.id).at(-1);
  if (last?.status !== 'succeeded' || last.result?.completed !== true) return;
  if (openFollowUps(ctx, origin.id).length > 0) return;
  const done = ctx.repos.columns
    .listByProject(origin.project_id)
    .find((c) => c.role === 'done' && c.trigger?.on_enter !== 'start_run');
  if (!done) return;
  const project = ctx.repos.projects.get(origin.project_id)!;
  const refs = followUps(ctx, origin.id).map((c) => cardRef(project, c));
  addSystemComment(ctx, origin.id, 'run.follow_ups_done', { refs: refs.join(', ') });
  moveCard(ctx, origin.id, { column_id: done.id }, 'system');
}
