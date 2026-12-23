import { queryOptions } from '@tanstack/react-query';
import { api } from '../lib/api.ts';

export const SYNC_ERROR_REASONS = [
  'not_run',
  'rate_limited',
  'unauthorized',
  'not_found',
  'invalid_config',
  'transient',
  'permanent',
];

export interface StaleSync {
  source_id: string;
  name: string;
  last_success_at: string | null;
  reason: string;
}

export const staleSyncQuery = queryOptions({
  queryKey: ['sync', 'stale'],
  // The practice mode and older servers have no such route; no notice then.
  queryFn: () => api<{ stale?: StaleSync[] }>('/diagnostics/sync'),
  refetchInterval: 60_000,
  retry: false,
});
