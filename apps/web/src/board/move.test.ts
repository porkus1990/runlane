import { expect, test } from 'vitest';
import { applyMove, neighbours } from './move.ts';
import type { ApiCard } from './types.ts';

const card = (id: string, column_id: string) => ({ id, column_id }) as ApiCard;
const cards = [card('a', 'x'), card('b', 'x'), card('c', 'y')];
const ids = (list: ApiCard[]) => list.map((c) => `${c.id}:${c.column_id}`);

test('neighbours of a list position', () => {
  expect(neighbours(['a', 'b', 'c'], 'a')).toEqual({ after_id: null, before_id: 'b' });
  expect(neighbours(['a', 'b', 'c'], 'c')).toEqual({ after_id: 'b', before_id: null });
  expect(neighbours(['a'], 'a')).toEqual({ after_id: null, before_id: null });
});

test('a move follows after, then before, then the end', () => {
  const to = (after_id: string | null, before_id: string | null, column_id = 'y') =>
    ids(applyMove(cards, 'a', { column_id, after_id, before_id }));
  expect(to('c', null)).toEqual(['b:x', 'c:y', 'a:y']);
  expect(to(null, 'c')).toEqual(['b:x', 'a:y', 'c:y']);
  expect(to(null, null)).toEqual(['b:x', 'c:y', 'a:y']);
});
