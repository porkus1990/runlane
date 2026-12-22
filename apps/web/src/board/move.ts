/** Positions on the board, shared by drag and drop and the optimistic update. */
import type { BoardCard } from './types.ts';

export interface MoveTarget {
  column_id: string;
  after_id: string | null;
  before_id: string | null;
}

/** Neighbours of `id` in the new order of a list, as the move endpoints expect them. */
export function neighbours(ids: readonly string[], id: string) {
  const index = ids.indexOf(id);
  return { after_id: ids[index - 1] ?? null, before_id: ids[index + 1] ?? null };
}

/** The server's rule: after `after_id`, else before `before_id`, else at the end. */
export function applyMove<T extends BoardCard>(
  cards: T[],
  cardId: string,
  target: MoveTarget,
): T[] {
  const card = cards.find((c) => c.id === cardId);
  if (!card) return cards;
  const rest = cards.filter((c) => c.id !== cardId);
  const after = rest.findIndex((c) => c.id === target.after_id);
  const before = rest.findIndex((c) => c.id === target.before_id);
  const index = after >= 0 ? after + 1 : before >= 0 ? before : rest.length;
  return rest.toSpliced(index, 0, { ...card, column_id: target.column_id });
}
