import { expect, test } from 'vitest';
import { filtersFromSearch, filtersToSearch, isFiltering, matches, NO_FILTERS } from './filters.ts';
import type { ApiCard } from './types.ts';

const card = {
  ref: 'DEMO-3',
  title: 'Login bauen',
  body: 'mit Passkey',
  labels: ['web'],
  kind: 'code',
  priority: 'hoch',
  assignee: 'agent:default',
} as ApiCard;

test('all set filters must match', () => {
  expect(matches(card, NO_FILTERS)).toBe(true);
  expect(matches(card, { ...NO_FILTERS, q: 'demo-3', label: 'web', agentOnly: true })).toBe(true);
  expect(matches(card, { ...NO_FILTERS, q: 'passkey', priority: 'niedrig' })).toBe(false);
  expect(matches(card, { ...NO_FILTERS, kind: 'action' })).toBe(false);
  expect(matches({ ...card, assignee: 'user:1' }, { ...NO_FILTERS, agentOnly: true })).toBe(false);
});

test("'my cards' shows only what the signed-in person is assigned to, and lives in the address", () => {
  const mine = { ...NO_FILTERS, mine: true, userId: '1' };
  expect(matches({ ...card, assignee: 'user:1' }, mine)).toBe(true);
  expect(matches({ ...card, assignee: 'user:2' }, mine)).toBe(false);
  expect(matches({ ...card, assignee: null }, mine)).toBe(false);
  expect(filtersToSearch(mine)).toEqual({ mine: '1' });
  expect(filtersFromSearch({ mine: '1' }).mine).toBe(true);
  expect(isFiltering(mine)).toBe(true);
});
