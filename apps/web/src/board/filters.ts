/** Filters of the board page; applied in the browser to the loaded cards. */
import {
  CARD_KINDS,
  CARD_PRIORITIES,
  COLUMN_ROLES,
  type CardKind,
  type CardPriority,
  type ColumnRole,
} from '@runlane/shared';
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
  /** Shows the archive of the project instead of the columns. */
  archived: boolean;
}

export const NO_FILTERS: Filters = {
  q: '',
  label: '',
  kind: '',
  priority: '',
  role: '',
  agentOnly: false,
  archived: false,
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

/** Whether anything narrows the shown cards (the archive view is not a filter). */
export const isFiltering = (filters: Filters): boolean =>
  !!(
    filters.q.trim() ||
    filters.label ||
    filters.kind ||
    filters.priority ||
    filters.role ||
    filters.agentOnly
  );

/** The address parameters of the filters; unset ones are left out. */
export function filtersToSearch(filters: Filters): Record<string, string> {
  return {
    ...(filters.q && { q: filters.q }),
    ...(filters.label && { label: filters.label }),
    ...(filters.kind && { kind: filters.kind }),
    ...(filters.priority && { priority: filters.priority }),
    ...(filters.role && { status: filters.role }),
    ...(filters.agentOnly && { agent: '1' }),
    ...(filters.archived && { archived: '1' }),
  };
}

/** Reads the filters back; values from a hand-written address that nobody knows are dropped. */
export function filtersFromSearch(search: Record<string, unknown>): Filters {
  const text = (key: string) => (search[key] === undefined ? '' : String(search[key]));
  const one = <T extends string>(values: readonly T[], key: string): T | '' =>
    values.find((value) => value === text(key)) ?? '';
  return {
    q: text('q').slice(0, 200),
    label: text('label'),
    kind: one(CARD_KINDS, 'kind'),
    priority: one(CARD_PRIORITIES, 'priority'),
    role: one(COLUMN_ROLES, 'status'),
    agentOnly: text('agent') === '1',
    archived: text('archived') === '1',
  };
}
