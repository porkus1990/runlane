import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../lib/api.ts';
import { useServerEvent } from '../../lib/events.ts';
import type { Candidate, Import, ImportSummary } from './types.ts';

export const importReposQuery = (connection: string) =>
  queryOptions({
    queryKey: ['import-repos', connection],
    queryFn: () =>
      api<{ repos: Candidate[] }>('/import/repos?connection_id=' + encodeURIComponent(connection)),
    enabled: !!connection,
  });

export const importsQuery = queryOptions({
  queryKey: ['imports'],
  queryFn: () => api<{ imports: ImportSummary[] }>('/imports').then((r) => r.imports),
});

export const isBusy = (current: Import) =>
  current.tasks.some((t) => t.status === 'queued' || t.status === 'running');

export function useImport(id: string) {
  const client = useQueryClient();
  useServerEvent('import', () => void client.invalidateQueries({ queryKey: ['imports'] }));
  return useQuery({
    queryKey: ['imports', id],
    queryFn: () => api<{ import: Import }>(`/imports/${id}`).then((r) => r.import),
    // In case an event got lost or a runner connects.
    refetchInterval: (query) => (query.state.data && isBusy(query.state.data) ? 3000 : false),
  });
}

interface Change {
  path?: string;
  method?: string;
  body: unknown;
}

/** Changes an import; the answer is its new state. */
export function useImportAction(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ path = '', method = 'POST', body }: Change) =>
      api<{ import: Import }>(`/imports/${id}${path}`, { method, body }),
    onSuccess: ({ import: next }) => {
      client.setQueryData(['imports', id], next);
      void client.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}

interface RunnerInfo {
  id: string;
  name: string;
  status: string;
  capabilities: { executors: string[] };
}

export function useRunners() {
  return useQuery({
    queryKey: ['runners'],
    queryFn: () => api<{ runners: RunnerInfo[] }>('/runners').then((r) => r.runners),
  });
}

/** Which agent analyses, and the owner's notes for it. */
export function useAgentChoice() {
  const runners = useRunners();
  const [chosen, setExecutor] = useState<string | null>(null);
  const [hint, setHint] = useState('');
  const executors = [
    ...new Set(
      (runners.data ?? [])
        .filter((r) => r.status !== 'offline')
        .flatMap((r) => r.capabilities.executors)
        // Only these can work read-only (see the server).
        .filter((e) => e === 'claude-code' || e === 'fake'),
    ),
  ];
  const executor = chosen ?? executors[0] ?? 'claude-code';
  return { executors, executor, setExecutor, hint, setHint };
}
