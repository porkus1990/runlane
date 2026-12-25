/** The filters of the board live in the address; nobody can smuggle unknown values in. */
import { describe, expect, test } from 'vitest';
import { filtersFromSearch, filtersToSearch, isFiltering, matches, NO_FILTERS } from './filters.ts';
import type { BoardCard } from './types.ts';

const all = {
  ...NO_FILTERS,
  q: 'x',
  label: 'web',
  kind: 'code',
  priority: 'hoch',
  role: 'review',
  agentOnly: true,
  archived: true,
} as const;

describe('address', () => {
  test('unset filters leave no parameter', () => {
    expect(filtersToSearch(NO_FILTERS)).toEqual({});
  });

  test('every set filter survives the round trip', () => {
    const search = filtersToSearch(all);
    expect(search).toEqual({
      q: 'x',
      label: 'web',
      kind: 'code',
      priority: 'hoch',
      status: 'review',
      agent: '1',
      archived: '1',
    });
    expect(filtersFromSearch(search)).toEqual(all);
  });

  test('drops unknown values and cuts an endless search text', () => {
    const filters = filtersFromSearch({
      q: 'a'.repeat(300),
      kind: 'virus',
      priority: 7,
      status: 'x',
      agent: 'yes',
      archived: 1,
    });
    expect(filters.q).toHaveLength(200);
    expect(filters).toMatchObject({
      kind: '',
      priority: '',
      role: '',
      agentOnly: false,
      archived: true,
    });
  });

  test('looking at the archive or typing blanks is not filtering', () => {
    expect(isFiltering({ ...NO_FILTERS, q: '  ', archived: true })).toBe(false);
    for (const key of ['q', 'label', 'kind', 'priority', 'role', 'agentOnly'] as const) {
      expect(isFiltering({ ...NO_FILTERS, [key]: all[key] }), key).toBe(true);
    }
  });
});

describe('matching', () => {
  const card = { id: '1', ref: 'A-1', title: 'T', labels: [] } as unknown as BoardCard;

  test('a card without text or assignee only matches what it has', () => {
    expect(matches(card, { ...NO_FILTERS, q: 'zzz' })).toBe(false);
    expect(matches(card, { ...NO_FILTERS, agentOnly: true })).toBe(false);
    expect(matches(card, { ...NO_FILTERS, label: 'web' })).toBe(false);
  });

  test('a hit of the server search counts although the text does not show it', () => {
    expect(matches(card, { ...NO_FILTERS, q: 'zzz', matchedIds: new Set(['1']) })).toBe(true);
    expect(matches(card, { ...NO_FILTERS, q: 'zzz', matchedIds: new Set(['2']) })).toBe(false);
  });
});
