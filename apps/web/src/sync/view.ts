/** Display logic of the sync status, conflicts and card origin (pure, tested in `view.test.ts`). */
import type { SyncDirection } from '@runlane/shared';
import type { HintOverview, ProjectLink, SyncConflict, SyncHint, SyncRun } from './api.ts';

/** Only plain http(s) URLs become links; anything else (`javascript:`, `data:`, relative) is dropped. */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export interface CardOrigin {
  linkId: string | null;
  /** Source name if the link is known, else the connector name stored on the card. */
  source: string;
  board: string | null;
  url: string | null;
}

/** Origin of a card synced by the sync (`external_ref.provider === 'sync'`), `null` for any other card. */
export function cardOrigin(
  ref: { provider: string; type: string; url?: string | undefined; [key: string]: unknown } | null,
  links: ProjectLink[] | undefined,
): CardOrigin | null {
  if (!ref || ref.provider !== 'sync') return null;
  const linkId = typeof ref['link_id'] === 'string' ? ref['link_id'] : null;
  const link = linkId ? links?.find((l) => l.id === linkId) : undefined;
  return {
    linkId,
    source: link?.source.name ?? ref.type,
    board: link?.board.name ?? null,
    url: safeHttpUrl(ref.url),
  };
}

/** Duration of a finished run in whole seconds, `null` while it runs or if the dates are broken. */
export function runSeconds(run: Pick<SyncRun, 'started_at' | 'finished_at'>): number | null {
  if (!run.finished_at) return null;
  const ms = Date.parse(run.finished_at) - Date.parse(run.started_at);
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 1000) : null;
}

export const RUN_COUNT_KEYS = ['created', 'updated', 'archived', 'conflicts', 'pushed'] as const;
export type RunCountKey = (typeof RUN_COUNT_KEYS)[number];

/** The counters shown per run; a missing counter is 0. */
export function runCounts(run: Pick<SyncRun, 'counts'>): Record<RunCountKey, number> {
  const pick = (key: string) => {
    const value = run.counts[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  };
  return {
    created: pick('created'),
    updated: pick('updated'),
    archived: pick('archived'),
    conflicts: pick('conflicts'),
    pushed: pick('pushed'),
  };
}

const KNOWN_ERRORS = [
  'rate_limited',
  'unauthorized',
  'not_found',
  'invalid_config',
  'transient',
  'permanent',
  'push_rejected',
  'truncated',
  'awaiting_switch',
] as const;

/** i18n key suffix of an error code; unknown codes fall back to `unknown` (never shows raw server text). */
export function errorKey(code: string): (typeof KNOWN_ERRORS)[number] | 'unknown' {
  return (KNOWN_ERRORS as readonly string[]).includes(code)
    ? (code as (typeof KNOWN_ERRORS)[number])
    : 'unknown';
}

/** Under this rule Runlane is the leading board: changes of the source are hints, not conflicts. */
export function usesHints(link: Pick<ProjectLink, 'conflict_rule'> | undefined): boolean {
  return link?.conflict_rule === 'runlane_leads';
}

/** Open entries of all links, split into hints and conflicts (the badges at the project). */
export function openCounts(links: ProjectLink[] | undefined): {
  hints: number;
  conflicts: number;
} {
  const counts = { hints: 0, conflicts: 0 };
  for (const link of links ?? []) {
    counts[usesHints(link) ? 'hints' : 'conflicts'] += Math.max(0, link.open_conflicts);
  }
  return counts;
}

/**
 * Counts of the project badges. The overview counts hints per card without naming the link, so it is used for
 * them only where every link is led by Runlane.
 */
export function syncCounts(
  links: ProjectLink[] | undefined,
  cards: HintOverview[] | undefined,
): { hints: number; conflicts: number; unsent: number } {
  const counts = openCounts(links);
  const sum = (key: 'hints' | 'unsent') => (cards ?? []).reduce((n, card) => n + card[key], 0);
  const leadingOnly = !!links?.length && links.every(usesHints);
  return {
    ...counts,
    hints: leadingOnly && cards ? sum('hints') : counts.hints,
    unsent: sum('unsent'),
  };
}

/** A source that can be written to gets two directions once a profile says what may be written. */
export function suggestedDirection(
  capabilities: readonly string[] | undefined,
  profile: string,
): SyncDirection {
  return capabilities?.includes('push') && profile !== '' ? 'two_way' : 'import';
}

const UNSENT_REASONS = [
  'unknown_status',
  'rejected',
  'waiting_review',
  'review_rejected',
  'unreachable',
  'import_only',
  'gone',
  'pending',
] as const;

export function unsentReason(reason: string): (typeof UNSENT_REASONS)[number] | 'other' {
  return (UNSENT_REASONS as readonly string[]).includes(reason)
    ? (reason as (typeof UNSENT_REASONS)[number])
    : 'other';
}

/** True for a link that only brings in although its source takes writes and the mapping names fields. */
export function canEnableReport(
  link: Pick<ProjectLink, 'direction' | 'mapping'>,
  capabilities: readonly string[] | undefined,
): boolean {
  if (link.direction !== 'import' || !capabilities?.includes('push')) return false;
  const { writable = [], protected: closed = [] } = link.mapping;
  return writable.some((field) => !closed.includes(field));
}

/** What a decision sends: exactly the chosen hints, each with the mark of what was shown. */
export function seenHints(hints: SyncHint[], ids: string[]): { id: string; seen: string }[] {
  return hints.filter((h) => ids.includes(h.id)).map(({ id, seen }) => ({ id, seen }));
}

/** Splits the open entries by the rule of their link; an unknown link counts as a conflict. */
export function splitByRule(
  conflicts: SyncConflict[],
  links: ProjectLink[],
): { hints: SyncConflict[]; conflicts: SyncConflict[] } {
  const leading = new Set(links.filter(usesHints).map((l) => l.id));
  return {
    hints: conflicts.filter((c) => leading.has(c.link_id)),
    conflicts: conflicts.filter((c) => !leading.has(c.link_id)),
  };
}

/** The deletion hint is decided on its own, all other fields together. */
export function splitHints(hints: SyncHint[]): { deleted: SyncHint | null; fields: SyncHint[] } {
  return {
    deleted: hints.find((h) => h.field === 'deleted') ?? null,
    fields: hints.filter((h) => h.field !== 'deleted'),
  };
}

/** Preselected is everything the person did not change themselves; their own choice goes first. */
export function isSelected(hint: SyncHint, choices: ReadonlyMap<string, boolean>): boolean {
  return choices.get(hint.id) ?? !hint.local_changed;
}

export function selectedHintIds(
  hints: SyncHint[],
  choices: ReadonlyMap<string, boolean>,
): string[] {
  return hints.filter((h) => isSelected(h, choices)).map((h) => h.id);
}

/** Taking over needs a selection whose source values could all be read. */
export function canTake(hints: SyncHint[], selected: string[]): boolean {
  return selected.length > 0 && hints.every((h) => !selected.includes(h.id) || !h.external_error);
}

export interface ConflictGroup {
  cardId: string | null;
  conflicts: SyncConflict[];
}

/** Open conflicts grouped by card (conflicts without a card form one group), in order of first appearance. */
export function groupConflicts(conflicts: SyncConflict[]): ConflictGroup[] {
  const groups = new Map<string, ConflictGroup>();
  for (const conflict of conflicts) {
    if (conflict.state !== 'open') continue;
    const key = conflict.card_id ?? '';
    const group = groups.get(key) ?? { cardId: conflict.card_id, conflicts: [] };
    group.conflicts.push(conflict);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Rows of the hint list: cards with open hints, then cards that only have unsent changes. */
export function hintRows(
  hints: SyncConflict[],
  overview: HintOverview[],
): (ConflictGroup & { unsent: number })[] {
  const unsent = new Map(overview.filter((c) => c.unsent > 0).map((c) => [c.card_id, c.unsent]));
  const rows = groupConflicts(hints).map((group) => {
    const count = (group.cardId && unsent.get(group.cardId)) || 0;
    if (group.cardId) unsent.delete(group.cardId);
    return { ...group, unsent: count };
  });
  for (const [cardId, count] of unsent) rows.push({ cardId, conflicts: [], unsent: count });
  return rows;
}

/** Cards that have at least one open conflict. */
export function conflictCardIds(conflicts: SyncConflict[] | undefined): Set<string> {
  const ids = new Set<string>();
  for (const c of conflicts ?? []) if (c.state === 'open' && c.card_id) ids.add(c.card_id);
  return ids;
}
