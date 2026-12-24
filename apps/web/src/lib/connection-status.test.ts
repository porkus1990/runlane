import { expect, test } from 'vitest';
import { bannerFor, rank } from './connection-status.ts';

test('revoked access ranks before no network, which ranks before a lost live connection', () => {
  expect(rank(bannerFor(['open']), true)).toBe('none');
  expect(rank(bannerFor(['open']), false)).toBe('offline');
  expect(rank(bannerFor(['open', 'reconnecting']), true)).toBe('lost');
  expect(rank(bannerFor(['reconnecting']), false)).toBe('offline');
  expect(rank(bannerFor(['reconnecting', 'denied']), false)).toBe('denied');
});
