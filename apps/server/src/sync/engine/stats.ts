/**
 * Sync figures for the metrics endpoint and the diagnostics (SY-3a). Labels are fixed enumerations only
 * (connector name, run kind, run status); links, boards and projects never appear as labels.
 */
import type { AppContext } from '../../context.ts';

type Status = 'succeeded' | 'failed';
type Kind = 'pull' | 'discover' | 'push';

const counters = new WeakMap<AppContext, Map<string, number>>();
const pushCounters = new WeakMap<AppContext, Map<string, number>>();

export type PushResultLabel = 'applied' | 'conflict' | 'rejected' | 'retry' | 'dead';
/** Hard cap on distinct connector names in the metrics (names come from installed connectors, not from users). */
const MAX_SERIES = 200;

const SAFE_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function recordRun(ctx: AppContext, connector: string, kind: Kind, status: Status): void {
  let map = counters.get(ctx);
  if (!map) counters.set(ctx, (map = new Map()));
  const name = SAFE_NAME.test(connector) ? connector : 'other';
  let key = `${name}\u0000${kind}\u0000${status}`;
  if (!map.has(key) && map.size >= MAX_SERIES) key = `other\u0000${kind}\u0000${status}`;
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** One outgoing change and what became of it (`runlane_sync_push_total{connector,result}`). */
export function recordPush(
  ctx: AppContext,
  connector: string,
  result: PushResultLabel,
  by = 1,
): void {
  let map = pushCounters.get(ctx);
  if (!map) pushCounters.set(ctx, (map = new Map()));
  const name = SAFE_NAME.test(connector) ? connector : 'other';
  let key = `${name}\u0000${result}`;
  if (!map.has(key) && map.size >= MAX_SERIES) key = `other\u0000${result}`;
  map.set(key, (map.get(key) ?? 0) + by);
}

/** Age in seconds of the oldest "last success" over all links that succeeded at least once (max, no link labels). */
function lastSuccessAgeSeconds(ctx: AppContext, nowMs: number): number {
  const row = ctx.db.$client
    .prepare(
      `SELECT max(? - strftime('%s', last) * 1000) AS age FROM (
         SELECT max(finished_at) AS last FROM sync_runs
         WHERE kind = 'pull' AND status = 'succeeded' AND link_id IS NOT NULL GROUP BY link_id
       )`,
    )
    .get(nowMs) as { age: number | null } | undefined;
  return row?.age ? Math.max(0, row.age / 1000) : 0;
}

/** Prometheus text for the sync families; empty counters still produce their `TYPE` lines. */
export function renderSyncMetrics(ctx: AppContext, nowMs = Date.now()): string {
  const lines: string[] = ['# TYPE runlane_sync_runs_total counter'];
  for (const [key, value] of [...(counters.get(ctx) ?? [])].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [connector, kind, status] = key.split('\u0000');
    lines.push(
      `runlane_sync_runs_total{connector="${connector}",kind="${kind}",status="${status}"} ${value}`,
    );
  }
  lines.push('# TYPE runlane_sync_push_total counter');
  for (const [key, value] of [...(pushCounters.get(ctx) ?? [])].sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    const [connector, result] = key.split('\u0000');
    lines.push(`runlane_sync_push_total{connector="${connector}",result="${result}"} ${value}`);
  }
  lines.push(
    '# TYPE runlane_sync_push_dead gauge',
    `runlane_sync_push_dead ${ctx.repos.syncOutbox.countByState('dead')}`,
    '# TYPE runlane_sync_conflicts_open gauge',
    `runlane_sync_conflicts_open ${ctx.repos.syncConflicts.countOpen()}`,
    '# TYPE runlane_sync_link_last_success_age_seconds gauge',
    `runlane_sync_link_last_success_age_seconds ${lastSuccessAgeSeconds(ctx, nowMs)}`,
  );
  return `${lines.join('\n')}\n`;
}

/** For the diagnostics notices: any link or source in `error`, any open conflict. */
export function syncNoticeFlags(ctx: AppContext): { failing: boolean; conflictsOpen: boolean } {
  const failing =
    ctx.repos.syncSources.countByStatus().error > 0 ||
    // A change that ran out of attempts (dead letter) is as much a failure as a failing link.
    ctx.repos.syncOutbox.countByState('dead') > 0 ||
    ctx.repos.syncLinks.list().some((link) => link.status === 'error');
  return { failing, conflictsOpen: ctx.repos.syncConflicts.countOpen() > 0 };
}
