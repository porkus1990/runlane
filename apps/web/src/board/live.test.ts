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

test('an order update refreshes the inbox and the affected ticket without reloading the board', () => {
  const client = new QueryClient();
  const b = batchChanges(client);
  vi.useFakeTimers();
  try {
    const ticket = ['task-automation', 'card', 'card1'];
    const other = ['task-automation', 'card', 'card2'];
    const policy = ['task-automation', 'project', 'project1'];
    const inbox = ['projects', 'workspace', 'inbox'];
    const board = ['board', 'project1'];
    for (const key of [ticket, other, policy, inbox, board]) client.setQueryData(key, {});
    b.add({ type: 'automation.updated', project_id: 'project1', data: { card_id: 'card1' } });
    vi.advanceTimersByTime(100);
    for (const key of [ticket, policy, inbox])
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    for (const key of [other, board]) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  } finally {
    b.cancel();
    client.clear();
    vi.useRealTimers();
  }
});
