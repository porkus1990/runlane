/** Coalesce bursts while keeping unrelated boards and open cards warm. */
import { useQueryClient, type QueryClient, type QueryFilters } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import type { ServerEvent } from '@runlane/shared';
import { useServerEvent } from '../lib/events.ts';
import type { BoardData, CardDetail } from './types.ts';

function concerns(event: ServerEvent, cardId: unknown) {
  if (!/^(run|card|approval)\./.test(event.type)) return false;
  const data = event.data as {
    card_id?: string;
    card?: { id?: string };
    run?: { card_id?: string };
  } | null;
  const id = data?.card?.id ?? data?.card_id ?? data?.run?.card_id;
  return !id || id === cardId;
}

export function batchChanges(client: QueryClient) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending: ServerEvent[] = [];
  function flush() {
    timer = undefined;
    const batch = pending.splice(0);
    const orders = batch.filter((e) => e.type.startsWith('automation.'));
    const changes = batch.filter(
      (e) => !e.type.startsWith('run') && !e.type.startsWith('automation.'),
    );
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
        if (area === 'task-automation') {
          const id = query.queryKey[2];
          // The state of a card also changes with its runs, approvals and pull request.
          if (section === 'card' && batch.some((event) => concerns(event, id))) return true;
          return orders.some((event) => {
            const card = (event.data as { card_id?: string } | undefined)?.card_id;
            if (section === 'project') return !event.project_id || id === event.project_id;
            return !card || card === id;
          });
        }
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
  useServerEvent('automation', updates.add);
  useServerEvent('card', updates.add);
  useServerEvent('column', updates.add);
  useServerEvent('project', updates.add);
  useServerEvent('run', updates.add);
  useServerEvent('runner', updates.add);
  useServerEvent('approval', updates.add);
}
