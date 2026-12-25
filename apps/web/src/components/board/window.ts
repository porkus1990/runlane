/**
 * Column windowing: a column with more than `WINDOW_THRESHOLD` cards first shows `WINDOW_STEP` of
 * them; "show more" reveals the next `WINDOW_STEP`. Drag and drop keeps working on the full list.
 */

export const WINDOW_THRESHOLD = 100;
export const WINDOW_STEP = 50;

/** How many cards of `total` are rendered when `requested` were asked for (initially the step). */
export function shownCount(total: number, requested: number, threshold = WINDOW_THRESHOLD): number {
  if (total <= threshold) return total;
  return Math.min(total, Math.max(WINDOW_STEP, requested));
}

/**
 * The cards to render. A card that is being dragged stays in the list even when it sits behind the
 * window, otherwise the sortable would lose its active item mid-drag. Selected cards stay too: what
 * a bulk change hits is on the board.
 */
export function windowCards<T extends { id: string }>(
  cards: readonly T[],
  requested: number,
  pinnedId: string | null,
  keep?: ReadonlySet<string>,
): T[] {
  const count = shownCount(cards.length, requested);
  const head = cards.slice(0, count);
  if (count >= cards.length || (pinnedId === null && !keep?.size)) return head;
  return cards.filter((c, i) => i < count || c.id === pinnedId || keep?.has(c.id));
}

/** Cards still hidden, and how many the next click reveals. */
export function remaining(total: number, requested: number, threshold = WINDOW_THRESHOLD) {
  const hidden = total - shownCount(total, requested, threshold);
  return { hidden, next: Math.min(WINDOW_STEP, hidden) };
}
