/** Display logic of the sync status, conflicts and card origin (pure, tested in `view.test.ts`). */
import type { SyncConflict, SyncRun, ProjectLink } from './api.ts';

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

/** Sum of the open conflicts of all links (the badge at the project). */
export function openConflictTotal(links: ProjectLink[] | undefined): number {
  return (links ?? []).reduce((sum, link) => sum + Math.max(0, link.open_conflicts), 0);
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

/** Cards that have at least one open conflict. */
export function conflictCardIds(conflicts: SyncConflict[] | undefined): Set<string> {
  const ids = new Set<string>();
  for (const c of conflicts ?? []) if (c.state === 'open' && c.card_id) ids.add(c.card_id);
  return ids;
}
