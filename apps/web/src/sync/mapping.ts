/** Pure logic of the mapping editor (status -> column, fields -> card fields, writable/protected lists). */
import {
  COLUMN_ROLES,
  SYNC_CARD_FIELDS,
  SYNC_MAPPING_LIMITS,
  type Column,
  type SyncFieldTarget,
  type SyncMapping,
  type SyncStatusTarget,
} from '@runlane/shared';

export const emptyMapping = (): SyncMapping => ({
  status_field: null,
  statuses: [],
  fields: [],
  writable: [],
  protected: [],
  allow_trigger_columns: false,
});

/** Mapping from a server answer; missing parts fall back to the empty default (fail safe). */
export function normalizeMapping(raw: unknown): SyncMapping {
  const base = emptyMapping();
  if (typeof raw !== 'object' || raw === null) return base;
  const m = raw as Partial<SyncMapping>;
  return {
    status_field: typeof m.status_field === 'string' ? m.status_field : null,
    statuses: Array.isArray(m.statuses) ? m.statuses : [],
    fields: Array.isArray(m.fields) ? m.fields : [],
    writable: Array.isArray(m.writable) ? m.writable : [],
    protected: Array.isArray(m.protected) ? m.protected : [],
    allow_trigger_columns: m.allow_trigger_columns === true,
    ...(typeof m.propagate_delete === 'boolean' ? { propagate_delete: m.propagate_delete } : {}),
  };
}

// ---- targets as select values ---------------------------------------------------------------

export const statusTargetValue = (target: SyncStatusTarget): string =>
  'role' in target ? `role:${target.role}` : `column:${target.column_id}`;

export function statusTargetOf(value: string): SyncStatusTarget | null {
  if (value.startsWith('role:')) {
    const role = value.slice(5);
    return (COLUMN_ROLES as readonly string[]).includes(role)
      ? { role: role as (typeof COLUMN_ROLES)[number] }
      : null;
  }
  if (value.startsWith('column:') && value.length > 7) return { column_id: value.slice(7) };
  return null;
}

export const fieldTargetValue = (target: SyncFieldTarget): string =>
  'field' in target ? `field:${target.field}` : `custom:${target.custom}`;

export function fieldTargetOf(value: string, customName = ''): SyncFieldTarget | null {
  if (value.startsWith('field:')) {
    const field = value.slice(6);
    return (SYNC_CARD_FIELDS as readonly string[]).includes(field)
      ? { field: field as (typeof SYNC_CARD_FIELDS)[number] }
      : null;
  }
  if (value === 'custom' || value.startsWith('custom:')) {
    const name = (value.startsWith('custom:') ? value.slice(7) : customName).trim();
    return name ? { custom: name } : null;
  }
  return null;
}

// ---- editing --------------------------------------------------------------------------------

export const addStatus = (m: SyncMapping): SyncMapping => ({
  ...m,
  statuses: [...m.statuses, { external: '', target: { role: 'todo' } }],
});
export const addField = (m: SyncMapping): SyncMapping => ({
  ...m,
  fields: [...m.fields, { external: '', target: { field: 'title' } }],
});

export function replaceAt<T>(list: T[], index: number, item: T): T[] {
  return list.map((entry, i) => (i === index ? item : entry));
}
export const removeAt = <T>(list: T[], index: number): T[] => list.filter((_, i) => i !== index);

/** One name per line, trimmed, without blanks and duplicates. */
export function parseNameList(text: string): string[] {
  return [
    ...new Set(
      text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
}
export const formatNameList = (list: string[]): string => list.join('\n');

/** Writable names that are also protected: protected wins, the editor tells the user. */
export const shadowedWritable = (m: SyncMapping): string[] =>
  m.writable.filter((name) => m.protected.includes(name));

// ---- validation -----------------------------------------------------------------------------

export type MappingProblem =
  | { code: 'emptyStatus'; index: number }
  | { code: 'duplicateStatus'; index: number; name: string }
  | { code: 'emptyField'; index: number }
  | { code: 'duplicateField'; index: number; name: string }
  | { code: 'unknownColumn'; index: number }
  | { code: 'tooMany'; list: 'statuses' | 'fields' | 'writable' | 'protected' }
  | { code: 'nameTooLong'; name: string };

/** Local checks before saving; the server validates again. */
export function mappingProblems(m: SyncMapping, columns: Pick<Column, 'id'>[]): MappingProblem[] {
  const problems: MappingProblem[] = [];
  const seenStatus = new Set<string>();
  m.statuses.forEach((row, index) => {
    const name = row.external.trim();
    if (!name) problems.push({ code: 'emptyStatus', index });
    else if (seenStatus.has(name)) problems.push({ code: 'duplicateStatus', index, name });
    seenStatus.add(name);
    const target = row.target;
    if ('column_id' in target && !columns.some((c) => c.id === target.column_id)) {
      problems.push({ code: 'unknownColumn', index });
    }
    if (name.length > SYNC_MAPPING_LIMITS.name)
      problems.push({ code: 'nameTooLong', name: name.slice(0, 20) });
  });
  const seenField = new Set<string>();
  m.fields.forEach((row, index) => {
    const name = row.external.trim();
    if (!name) problems.push({ code: 'emptyField', index });
    else if (seenField.has(name)) problems.push({ code: 'duplicateField', index, name });
    seenField.add(name);
    if (name.length > SYNC_MAPPING_LIMITS.name)
      problems.push({ code: 'nameTooLong', name: name.slice(0, 20) });
  });
  const limits: [SyncMapping[keyof SyncMapping], number, MappingProblem][] = [
    [m.statuses, SYNC_MAPPING_LIMITS.statuses, { code: 'tooMany', list: 'statuses' }],
    [m.fields, SYNC_MAPPING_LIMITS.fields, { code: 'tooMany', list: 'fields' }],
    [m.writable, SYNC_MAPPING_LIMITS.listed, { code: 'tooMany', list: 'writable' }],
    [m.protected, SYNC_MAPPING_LIMITS.listed, { code: 'tooMany', list: 'protected' }],
  ];
  for (const [list, max, problem] of limits) {
    if (Array.isArray(list) && list.length > max) problems.push(problem);
  }
  return problems;
}

/** Mapping with trimmed names, ready to send. */
export function cleanMapping(m: SyncMapping): SyncMapping {
  const status_field = m.status_field?.trim() || null;
  return {
    ...m,
    status_field,
    statuses: m.statuses.map((s) => ({ ...s, external: s.external.trim() })),
    fields: m.fields.map((f) => ({ ...f, external: f.external.trim() })),
    writable: parseNameList(m.writable.join('\n')),
    protected: parseNameList(m.protected.join('\n')),
  };
}

// ---- trigger columns ------------------------------------------------------------------------

/** Indices of status rows that land in a column with a trigger (the server refuses this without approval). */
export function triggerStatusRows(
  m: SyncMapping,
  columns: Pick<Column, 'id' | 'role' | 'trigger'>[],
): number[] {
  const rows: number[] = [];
  m.statuses.forEach((row, index) => {
    const hit =
      'column_id' in row.target
        ? columns.some(
            (c) => c.id === (row.target as { column_id: string }).column_id && c.trigger !== null,
          )
        : columns.some(
            (c) => c.role === (row.target as { role: string }).role && c.trigger !== null,
          );
    if (hit) rows.push(index);
  });
  return rows;
}

/** Whether two mappings are the same data (to enable "save" only after a change). */
export const sameMapping = (a: SyncMapping, b: SyncMapping): boolean =>
  JSON.stringify(cleanMapping(a)) === JSON.stringify(cleanMapping(b));
