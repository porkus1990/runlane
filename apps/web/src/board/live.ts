/** Reloads what an SSE event touched (docs/api/board.md, "Live-Ereignisse"). */
import { useQueryClient } from '@tanstack/react-query';
import { useServerEvent } from '../lib/events.ts';

export function useLiveBoard(): void {
  const client = useQueryClient();
  const reload = (...keys: string[]) => {
    for (const key of keys) void client.invalidateQueries({ queryKey: [key] });
  };
  useServerEvent('card', () => reload('board', 'card', 'projects'));
  useServerEvent('column', () => reload('board', 'card', 'projects'));
  useServerEvent('project', () => reload('board', 'projects'));
}
