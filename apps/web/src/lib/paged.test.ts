import { beforeEach, expect, test, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('./api.ts', () => ({ api }));
const { fetchPagedList, fetchPages } = await import('./paged.ts');

beforeEach(() => api.mockReset());

test('reports no truncation when the last page has no cursor', async () => {
  api.mockResolvedValueOnce({ runs: [1, 2], next_cursor: 'a' });
  api.mockResolvedValueOnce({ runs: [3], next_cursor: null });
  const result = await fetchPagedList('/runs', 'runs');
  expect(result).toEqual({ items: [1, 2, 3], truncated: false });
  expect(api.mock.calls[1]![0]).toContain('cursor=a');
});

test('reports truncation when the page bound stops reading with a cursor left', async () => {
  api.mockResolvedValue({ runs: [1], next_cursor: 'more' });
  const result = await fetchPagedList('/runs', 'runs', 3);
  expect(result.items).toHaveLength(3);
  expect(result.truncated).toBe(true);
  expect(api).toHaveBeenCalledTimes(3);
});

test('a list that ends exactly at the bound is not truncated', async () => {
  api.mockResolvedValueOnce({ runs: [1], next_cursor: 'a' });
  api.mockResolvedValueOnce({ runs: [2], next_cursor: null });
  expect((await fetchPagedList('/runs', 'runs', 2)).truncated).toBe(false);
});

test('fetchPages still returns the plain items', async () => {
  api.mockResolvedValueOnce({ cards: ['x'], next_cursor: null });
  expect(await fetchPages('/cards?role=review', 'cards')).toEqual(['x']);
});
