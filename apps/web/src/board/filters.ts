/** Filters of the board page; applied in the browser to the loaded cards. */
import type { CardKind, CardPriority, ColumnRole } from '@werkbank/shared';
import type { BoardCard } from './types.ts';

export interface Filters {
  q: string;
  matchedIds?: ReadonlySet<string>;
  label: string;
  kind: CardKind | '';
  priority: CardPriority | '';
  /** "Status": the role of the column. */
  role: ColumnRole | '';
  agentOnly: boolean;
}

export const NO_FILTERS: Filters = {
  q: '',
  label: '',
  kind: '',
  priority: '',
  role: '',
  agentOnly: false,
};

export function matches(card: BoardCard, filters: Filters): boolean {
  const needle = filters.q.trim().toLowerCase();
  return (
    (!needle ||
      filters.matchedIds?.has(card.id) ||
      [card.ref, card.title, card.body ?? ''].some((t) => t.toLowerCase().includes(needle))) &&
    (!filters.label || card.labels.includes(filters.label)) &&
    (!filters.kind || card.kind === filters.kind) &&
    (!filters.priority || card.priority === filters.priority) &&
    (!filters.agentOnly || card.assignee?.startsWith('agent:') === true)
  );
}
