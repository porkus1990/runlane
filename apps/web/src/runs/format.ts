import type { RunStatus, RunUsage } from '@runlane/shared';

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

/** The agent worked to the end and says that something is still open: no failure of the run. */
export const isUnfinished = (run: { status: RunStatus; exit_reason?: string | null }) =>
  run.status === 'failed' && run.exit_reason === 'not_completed';

/** Name (below `runs:status`) and colour of a run or of one entry of its log. */
export const runLook = (run: { status: RunStatus; exit_reason?: string | null }) =>
  isUnfinished(run)
    ? { name: 'not_completed', style: 'text-warning' }
    : { name: run.status, style: STATUS_STYLES[run.status] };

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
