import { expect, test } from 'vitest';
import type { ApiCard } from '../../board/types.ts';
import { WINDOW_STEP, remaining, shownCount, windowCards } from './window.ts';

const cards = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 'c' + i }) as ApiCard);

test('columns up to the threshold render completely', () => {
  expect(shownCount(100, WINDOW_STEP)).toBe(100);
  expect(windowCards(cards(100), WINDOW_STEP, null)).toHaveLength(100);
  expect(remaining(100, WINDOW_STEP)).toEqual({ hidden: 0, next: 0 });
});

test('larger columns start with one step and grow step by step', () => {
  expect(windowCards(cards(120), WINDOW_STEP, null)).toHaveLength(50);
  expect(remaining(120, 50)).toEqual({ hidden: 70, next: 50 });
  expect(remaining(120, 100)).toEqual({ hidden: 20, next: 20 });
  expect(shownCount(120, 150)).toBe(120);
  expect(remaining(120, 150)).toEqual({ hidden: 0, next: 0 });
});

test('the window keeps the order of the full list', () => {
  expect(windowCards(cards(120), 50, null).map((c) => c.id)[49]).toBe('c49');
});

test('a dragged card behind the window stays rendered', () => {
  const list = cards(120);
  const out = windowCards(list, 50, 'c80');
  expect(out).toHaveLength(51);
  expect(out.at(-1)?.id).toBe('c80');
  expect(windowCards(list, 50, 'c10')).toHaveLength(50);
  expect(windowCards(list, 50, 'unknown')).toHaveLength(50);
});

test('a lower threshold windows from there on', () => {
  expect(shownCount(50, WINDOW_STEP, WINDOW_STEP)).toBe(50);
  expect(shownCount(80, WINDOW_STEP, WINDOW_STEP)).toBe(50);
  expect(remaining(80, WINDOW_STEP, WINDOW_STEP)).toEqual({ hidden: 30, next: 30 });
});
