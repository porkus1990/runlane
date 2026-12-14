import { expect, test } from 'vitest';
import { matches, NO_FILTERS } from './filters.ts';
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
