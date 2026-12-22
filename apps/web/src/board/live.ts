/** Coalesce bursts while keeping unrelated boards and open cards warm. */
import { useQueryClient, type QueryClient, type QueryFilters } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import type { ServerEvent } from '@werkbank/shared';
import { useServerEvent } from '../lib/events.ts';
import type { BoardData, CardDetail } from './types.ts';

export function batchChanges(client: QueryClient) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending: ServerEvent[] = [];
  function flush() {
    timer = undefined;
    const batch = pending.splice(0);
    const changes = batch.filter((e) => !e.type.startsWith('run'));
    const projects = new Set(changes.map((e) => e.project_id));
    const affected = (id: string) => projects.has(null) || projects.has(id);
    const changedCards = new Set(
      changes.map((e) => {
        const data = e.data as { card_id?: string; card?: { id?: string } } | null;
        return data?.card?.id ?? data?.card_id;
      }),
    );
    const target: QueryFilters = {
      predicate: (query) => {
        const [area, section] = query.queryKey;
        if (area === 'projects') {
          if (section === 'workspace' || section === 'counts') return true;
          return !!changes.length;
        }
        if (!changes.length) return false;
        if (area === 'board-search') return true;
        if (area === 'board') {
          const board = query.state.data as BoardData | undefined;
          return !board || affected(board.project.id);
        }
        if (area === 'card') {
          const card = (query.state.data as CardDetail | undefined)?.card;
          return (
            !card ||
            (affected(card.project_id) &&
              (changedCards.has(undefined) || changedCards.has(card.id)))
          );
        }
        return false;
      },
    };
    // Initial page requests have no cached data yet. Invalidate alone would reuse them.
    void client.cancelQueries({ ...target, fetchStatus: 'fetching' });
    void client.invalidateQueries(target);
  }
  return {
    add(event: ServerEvent) {
      pending.push(event);
      timer ??= setTimeout(flush, 75);
    },
    cancel() {
      clearTimeout(timer);
      timer = undefined;
      pending.length = 0;
    },
  };
}
export function useLiveBoard(): void {
  const client = useQueryClient();
  const updates = useMemo(() => batchChanges(client), [client]);
  useEffect(() => updates.cancel, [updates]);
  useServerEvent('card', updates.add);
  useServerEvent('column', updates.add);
  useServerEvent('project', updates.add);
  useServerEvent('run', updates.add);
  useServerEvent('runner', updates.add);
}
