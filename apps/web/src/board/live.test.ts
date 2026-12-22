import { QueryClient } from '@tanstack/react-query';
import { test, vi, expect } from 'vitest';
import { batchChanges } from './live.ts';

test('one burst of 100 changes only invalidates the affected board, detail and counters', () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const b = batchChanges(client);
  try {
    for (const id of ['a', 'b']) {
      client.setQueryData(['board', id], { project: { id } });
      client.setQueryData(['card', id], { card: { project_id: id, id } });
    }
    client.setQueryData(['card', 'other'], { card: { project_id: 'a', id: 'other' } });
    client.setQueryData(['projects', 'counts'], { count: 5 });
    const calls = vi.spyOn(client, 'invalidateQueries');
    for (let i = 0; i < 100; i++)
      b.add({ type: 'card.updated', project_id: 'a', data: { card: { id: 'a' } } });
    vi.advanceTimersByTime(100);
    expect(calls).toHaveBeenCalledTimes(1);
    for (const key of ['board', 'card']) {
      expect(client.getQueryState([key, 'a'])?.isInvalidated).toBe(true);
      expect(client.getQueryState([key, 'b'])?.isInvalidated).toBe(false);
    }
    expect(client.getQueryState(['card', 'other'])?.isInvalidated).toBe(false);
    expect(client.getQueryState(['projects', 'counts'])?.isInvalidated).toBe(true);
  } finally {
    b.cancel();
    client.clear();
    vi.useRealTimers();
  }
});
