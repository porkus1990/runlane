/** Live refresh of the sync status: the server announces `sync.link` events (link id and state only). */
import { useQueryClient } from '@tanstack/react-query';
import { useServerEvent } from '../lib/events.ts';

/** Reloads links, runs, conflicts and the board of the project when one of its links starts or ends a run. */
export function useSyncLive(projectId: string): void {
  const client = useQueryClient();
  useServerEvent('sync', (event) => {
    if (event.project_id !== projectId) return;
    void client.invalidateQueries({ queryKey: ['sync', 'links'] });
    void client.invalidateQueries({ queryKey: ['sync', 'runs'] });
    void client.invalidateQueries({ queryKey: ['sync', 'conflicts'] });
    void client.invalidateQueries({ queryKey: ['sync', 'hints'] });
    void client.invalidateQueries({ queryKey: ['sync', 'hint-overview'] });
    void client.invalidateQueries({ queryKey: ['board'] });
    void client.invalidateQueries({ queryKey: ['card'] });
  });
}
