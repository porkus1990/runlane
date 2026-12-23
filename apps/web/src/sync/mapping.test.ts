import { describe, expect, test } from 'vitest';
import type { Column } from '@runlane/shared';
import {
  addField,
  addStatus,
  cleanMapping,
  emptyMapping,
  fieldTargetOf,
  fieldTargetValue,
  mappingProblems,
  normalizeMapping,
  parseNameList,
  removeAt,
  replaceAt,
  sameMapping,
  shadowedWritable,
  statusTargetOf,
  statusTargetValue,
  triggerStatusRows,
} from './mapping.ts';

const columns = [
  { id: 'c1', role: 'todo', trigger: null },
  { id: 'c2', role: 'running', trigger: { on_enter: 'start_run' } },
] as unknown as Column[];

describe('targets', () => {
  test('status targets round trip through the select value', () => {
    for (const target of [{ role: 'done' as const }, { column_id: 'c9' }]) {
      expect(statusTargetOf(statusTargetValue(target))).toEqual(target);
    }
    expect(statusTargetOf('role:nonsense')).toBeNull();
    expect(statusTargetOf('column:')).toBeNull();
    expect(statusTargetOf('')).toBeNull();
  });

  test('field targets: card field, custom field, empty custom name', () => {
    expect(fieldTargetOf(fieldTargetValue({ field: 'labels' }))).toEqual({ field: 'labels' });
    expect(fieldTargetOf('field:wer')).toBeNull();
    expect(fieldTargetOf('custom', ' prio ')).toEqual({ custom: 'prio' });
    expect(fieldTargetOf('custom', '  ')).toBeNull();
    expect(fieldTargetOf(fieldTargetValue({ custom: 'x' }))).toEqual({ custom: 'x' });
  });
});

describe('editing', () => {
  test('rows are added, replaced and removed without touching the original', () => {
    const base = emptyMapping();
    const withStatus = addStatus(base);
    expect(base.statuses).toHaveLength(0);
    expect(withStatus.statuses).toHaveLength(1);
    expect(addField(withStatus).fields).toHaveLength(1);
    expect(replaceAt([1, 2, 3], 1, 9)).toEqual([1, 9, 3]);
    expect(removeAt([1, 2, 3], 0)).toEqual([2, 3]);
  });

  test('name lists are trimmed and deduplicated', () => {
    expect(parseNameList(' a \n\nb\na\n')).toEqual(['a', 'b']);
  });

  test('a writable field that is also protected is reported', () => {
    const m = { ...emptyMapping(), writable: ['status', 'wer'], protected: ['wer'] };
    expect(shadowedWritable(m)).toEqual(['wer']);
  });

  test('a server answer with missing parts becomes a safe mapping', () => {
    expect(normalizeMapping(null)).toEqual(emptyMapping());
    expect(normalizeMapping({ allow_trigger_columns: 'yes' }).allow_trigger_columns).toBe(false);
    expect(normalizeMapping({ statuses: 'x' }).statuses).toEqual([]);
  });
});

describe('validation', () => {
  test('empty and duplicate names, unknown columns', () => {
    const m = {
      ...emptyMapping(),
      statuses: [
        { external: 'open', target: { role: 'todo' as const } },
        { external: ' open ', target: { role: 'done' as const } },
        { external: '', target: { column_id: 'weg' } },
      ],
      fields: [
        { external: 'a', target: { field: 'title' as const } },
        { external: 'a', target: { custom: 'x' } },
      ],
    };
    const codes = mappingProblems(m, columns).map((p) => p.code);
    expect(codes).toEqual(
      expect.arrayContaining(['duplicateStatus', 'emptyStatus', 'unknownColumn', 'duplicateField']),
    );
    expect(mappingProblems(emptyMapping(), columns)).toEqual([]);
  });

  test('count limits', () => {
    const m = { ...emptyMapping(), writable: Array.from({ length: 101 }, (_, i) => `f${i}`) };
    expect(mappingProblems(m, columns)).toEqual([{ code: 'tooMany', list: 'writable' }]);
  });

  test('trigger columns are found by role and by id', () => {
    const m = {
      ...emptyMapping(),
      statuses: [
        { external: 'a', target: { role: 'todo' as const } },
        { external: 'b', target: { role: 'running' as const } },
        { external: 'c', target: { column_id: 'c2' } },
        { external: 'd', target: { column_id: 'c1' } },
      ],
    };
    expect(triggerStatusRows(m, columns)).toEqual([1, 2]);
  });

  test('cleaning trims names; sameMapping ignores whitespace only', () => {
    const m = { ...emptyMapping(), status_field: ' state ', writable: [' a ', 'a'] };
    expect(cleanMapping(m)).toMatchObject({ status_field: 'state', writable: ['a'] });
    expect(sameMapping(m, cleanMapping(m))).toBe(true);
    expect(sameMapping(m, { ...m, allow_trigger_columns: true })).toBe(false);
  });
});
