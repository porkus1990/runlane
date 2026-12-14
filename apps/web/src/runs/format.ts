import type { RunStatus, RunUsage } from '@werkbank/shared';

export const STATUS_STYLES: Record<RunStatus, string> = {
  queued: 'text-muted',
  claimed: 'text-accent',
  preparing: 'text-accent',
  running: 'text-accent',
  awaiting_approval: 'text-warning',
  needs_input: 'text-warning',
  succeeded: 'text-success',
  failed: 'text-danger',
  cancelled: 'text-muted',
  timed_out: 'text-danger',
};

export const isWorking = (status: RunStatus) =>
  status === 'claimed' || status === 'preparing' || status === 'running';

export { formatUsd as formatCost, formatNumber } from '../i18n/format.ts';

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export const totalTokens = (usage: RunUsage) =>
  (usage.input_tokens ?? 0) +
  (usage.output_tokens ?? 0) +
  (usage.cache_read_tokens ?? 0) +
  (usage.cache_write_tokens ?? 0);
