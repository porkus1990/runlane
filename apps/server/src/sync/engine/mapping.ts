/**
 * Mapping of one external item onto card values (SY-3a). Pure functions: no database, no clock.
 *
 * A "target" is one comparable unit of a card: `title`, `text`, `priority`, `labels`, `type`, `custom:<key>`
 * or `status` (the column). For each target the engine keeps two hashes per item in `base_hashes`:
 * `e:<target>` (external side) and `l:<target>` (local side), both of the last synchronised value.
 */
import { createHash } from 'node:crypto';
import type { Column, JsonRecord, SyncMapping, SyncStatusTarget } from '@runlane/shared';
import { CARD_KINDS, CARD_PRIORITIES } from '@runlane/shared';
import type { Fields, JsonValue } from '@runlane/sync-sdk';

export const MAX_TITLE_LENGTH = 300;
export const MAX_LABELS = 50;
export const MAX_LABEL_LENGTH = 100;

/** Stable hash of a JSON value (object keys sorted). */
export function hashValue(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** True if the column starts runs when a card enters it (rule 1: sync never places cards there by itself). */
export const isTriggerColumn = (column: Pick<Column, 'trigger'>): boolean =>
  column.trigger?.on_enter === 'start_run';

export type Target =
  'title' | 'text' | 'priority' | 'labels' | 'type' | 'status' | `custom:${string}`;

/** Local representation of a target value (what is compared and hashed on both sides). */
export type TargetValue = string | string[] | JsonValue;

const PRIORITY_WORDS: Record<string, (typeof CARD_PRIORITIES)[number]> = {
  hoch: 'hoch',
  high: 'hoch',
  urgent: 'hoch',
  critical: 'hoch',
  kritisch: 'hoch',
  mittel: 'mittel',
  medium: 'mittel',
  normal: 'mittel',
  niedrig: 'niedrig',
  low: 'niedrig',
};

/** What a field could not be mapped to; counted per run, never with content. */
export type MapIssue = 'invalid_value' | 'unmapped_status';

export interface MappedItem {
  /** Values to apply, by target. `status` holds the external status string (resolved against columns later). */
  values: Map<Target, TargetValue>;
  issues: MapIssue[];
  /** External `url` field if it is a plain http(s) URL. */
  url: string | null;
}

function asString(value: JsonValue | undefined): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

function asLabels(value: JsonValue | undefined): string[] | null {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : null;
  if (!list) return null;
  const out: string[] = [];
  for (const entry of list) {
    const text = asString(entry)?.trim();
    if (text && !out.includes(text)) out.push(text.slice(0, MAX_LABEL_LENGTH));
    if (out.length >= MAX_LABELS) break;
  }
  return out;
}

/** Applies the mapping's field rules to the external fields. Fields not present in the item are left out. */
export function mapFields(fields: Fields, mapping: SyncMapping): MappedItem {
  const values = new Map<Target, TargetValue>();
  const issues: MapIssue[] = [];
  for (const { external, target } of mapping.fields) {
    if (!(external in fields)) continue;
    const raw = fields[external];
    if ('custom' in target) {
      values.set(`custom:${target.custom}`, raw as JsonValue);
      continue;
    }
    switch (target.field) {
      case 'title': {
        const title = asString(raw)?.trim().slice(0, MAX_TITLE_LENGTH);
        if (title) values.set('title', title);
        else issues.push('invalid_value');
        break;
      }
      case 'text': {
        const text = raw === null ? '' : asString(raw);
        if (text === null) issues.push('invalid_value');
        else values.set('text', text);
        break;
      }
      case 'priority': {
        const word = asString(raw)?.trim().toLowerCase();
        const priority = word ? PRIORITY_WORDS[word] : undefined;
        if (priority) values.set('priority', priority);
        else issues.push('invalid_value');
        break;
      }
      case 'labels': {
        const labels = asLabels(raw);
        if (labels) values.set('labels', labels);
        else issues.push('invalid_value');
        break;
      }
      case 'type': {
        const type = asString(raw)?.trim();
        if (type && (CARD_KINDS as readonly string[]).includes(type)) values.set('type', type);
        else issues.push('invalid_value');
        break;
      }
    }
  }
  if (mapping.status_field !== null && mapping.status_field in fields) {
    const status = asString(fields[mapping.status_field]);
    if (status === null) issues.push('invalid_value');
    else values.set('status', status);
  }
  return { values, issues, url: safeUrl(fields['url']) };
}

/** Only plain http(s) URLs are kept as a link to the original. */
function safeUrl(value: JsonValue | undefined): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Local value of a target, read from a card. */
export function localValue(
  card: {
    title: string;
    body: string;
    priority: string;
    labels: string[];
    kind: string;
    column_id: string;
    fields: JsonRecord;
  },
  target: Target,
): TargetValue {
  switch (target) {
    case 'title':
      return card.title;
    case 'text':
      return card.body;
    case 'priority':
      return card.priority;
    case 'labels':
      return card.labels;
    case 'type':
      return card.kind;
    case 'status':
      return card.column_id;
    default:
      return (card.fields[target.slice('custom:'.length)] ?? null) as JsonValue;
  }
}

/** Order columns as on the board. */
export const bySort = (a: Pick<Column, 'sort'>, b: Pick<Column, 'sort'>): number =>
  a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0;

export interface ColumnChoice {
  column: Column;
  /** The wanted column starts runs and was replaced (or used, if `allowed`). */
  trigger: 'none' | 'replaced' | 'allowed';
}

/**
 * Column for an external status value, or `null` if the mapping has no entry for it (or the target column is
 * gone). Trigger columns are replaced by the nearest safe column (previous first, then next) unless the
 * mapping has `allow_trigger_columns`.
 */
export function resolveStatusColumn(
  columns: Column[],
  mapping: SyncMapping,
  status: string,
): ColumnChoice | null {
  const entry = mapping.statuses.find((s) => s.external === status);
  if (!entry) return null;
  const sorted = [...columns].sort(bySort);
  const wanted = pickColumn(sorted, entry.target);
  if (!wanted) return null;
  if (!isTriggerColumn(wanted)) return { column: wanted, trigger: 'none' };
  if (mapping.allow_trigger_columns) return { column: wanted, trigger: 'allowed' };
  const safe = nearestSafe(sorted, wanted);
  return safe ? { column: safe, trigger: 'replaced' } : null;
}

function pickColumn(sorted: Column[], target: SyncStatusTarget): Column | null {
  if ('column_id' in target) return sorted.find((c) => c.id === target.column_id) ?? null;
  const ofRole = sorted.filter((c) => c.role === target.role);
  // Prefer a column without trigger, so a role with both kinds lands on the harmless one.
  return ofRole.find((c) => !isTriggerColumn(c)) ?? ofRole[0] ?? null;
}

function nearestSafe(sorted: Column[], wanted: Column): Column | null {
  const index = sorted.findIndex((c) => c.id === wanted.id);
  for (let distance = 1; distance < sorted.length; distance += 1) {
    const before = sorted[index - distance];
    if (before && !isTriggerColumn(before)) return before;
    const after = sorted[index + distance];
    if (after && !isTriggerColumn(after)) return after;
  }
  return null;
}

/** Column for a new card whose status is unmapped: first backlog/todo column without trigger, else any safe one. */
export function defaultColumn(columns: Column[]): Column | null {
  const sorted = [...columns].sort(bySort).filter((c) => !isTriggerColumn(c));
  return (
    sorted.find((c) => c.role === 'backlog') ??
    sorted.find((c) => c.role === 'todo') ??
    sorted[0] ??
    null
  );
}

/**
 * Direction of a new link nobody chose one for: both ways if the connector can write and the mapping has fields it
 * may write, else import only.
 */
export function defaultDirection(
  capabilities: readonly string[],
  mapping: Pick<SyncMapping, 'writable'>,
): 'import' | 'two_way' {
  return capabilities.includes('push') && mapping.writable.length > 0 ? 'two_way' : 'import';
}

/**
 * Mapping for an automatically connected board: title and text by name, the board's columns as statuses
 * (heuristic by title). Replaced by a profile (SY-8) via `EngineDeps.profileFor`.
 */
export function deriveMapping(columns: { id: string; title: string }[]): SyncMapping {
  const role = (
    title: string,
    index: number,
  ): Extract<SyncStatusTarget, { role: unknown }>['role'] => {
    const t = title.toLowerCase();
    if (/(done|erledigt|closed|fertig|abgeschlossen)/.test(t)) return 'done';
    if (/(review|prüfung|pruefung)/.test(t)) return 'review';
    if (/(wait|wartet|entscheidung)/.test(t)) return 'waiting';
    if (/(block)/.test(t)) return 'blocked';
    if (/(progress|doing|umsetzung|läuft|laeuft)/.test(t)) return 'running';
    return index === 0 ? 'backlog' : 'todo';
  };
  return {
    status_field: 'status',
    statuses: columns.slice(0, 100).map((c, i) => ({
      external: c.id,
      target: { role: role(c.title, i) },
    })),
    fields: [
      { external: 'title', target: { field: 'title' } },
      { external: 'text', target: { field: 'text' } },
    ],
    writable: [],
    protected: [],
    allow_trigger_columns: false,
  };
}
