/**
 * Sync sources that silently stopped: scheduled, not paused, and no success for at least two
 * intervals of their own schedule and at least one hour. Names, times and error codes only.
 */
import type { SyncLinkRow, SyncSourceRow } from '@runlane/db';
import type { AppContext } from '../context.ts';
import { nextRunAt } from '../sync/engine/engine.ts';
import { isLinkHeld } from '../sync/git-issues-link.ts';

const MIN_AGE_MS = 60 * 60_000;
/** Newest runs looked at; the engine gives a failing link up long before. */
const RUNS = 200;

export interface StaleSync {
  source_id: string;
  name: string;
  last_success_at: string | null;
  /** Error kind of the last run, or `not_run` if nothing failed and still nothing happened. */
  reason: string;
}

/** `truncated` is a successful run that stopped at a limit. */
const succeeded = (row: SyncSourceRow | SyncLinkRow) =>
  !!row.last_run_at && (!row.last_error_code || row.last_error_code === 'truncated');

export function staleSync(ctx: AppContext, now = new Date()): StaleSync[] {
  const { repos } = ctx;
  const tz = repos.settings.getValue('timezone');
  const held = isLinkHeld(ctx);

  /** When the second run after `since` was due, at the earliest one hour after it. */
  const overdue = (schedule: string, since: string) => {
    const first = nextRunAt(schedule, tz, new Date(since));
    const second = first && nextRunAt(schedule, tz, new Date(first));
    if (!second) return false;
    return now.getTime() > Math.max(Date.parse(second), Date.parse(since) + MIN_AGE_MS);
  };

  const lastSuccess = (source: SyncSourceRow, link?: SyncLinkRow) => {
    const row = link ?? source;
    if (succeeded(row)) return row.last_run_at;
    const runs = link
      ? repos.syncRuns.latestByLink(link.id, RUNS).filter((r) => r.kind === 'pull')
      : repos.syncRuns.latestBySource(source.id, RUNS).filter((r) => r.link_id === null);
    return runs.find((r) => r.status === 'succeeded')?.started_at ?? null;
  };

  return repos.syncSources.list().flatMap((source) => {
    const { schedule } = source;
    if (!schedule || source.status === 'paused') return [];
    const links = repos.syncLinks
      .listBySource(source.id)
      .filter((link) => link.status !== 'paused' && !held(link, source));
    // What gets synced are the links; a source without any only discovers boards.
    const late = (links.length ? links : [undefined]).flatMap((link) => {
      const success = lastSuccess(source, link);
      if (!overdue(schedule, success ?? (link ?? source).created_at)) return [];
      const reason = (link ?? source).last_error_code ?? source.last_error_code;
      return [{ success, reason: reason && reason !== 'truncated' ? reason : 'not_run' }];
    });
    // One entry per source: the link that has been waiting longest.
    const worst = late.sort((a, b) => (a.success ?? '').localeCompare(b.success ?? ''))[0];
    return worst
      ? [
          {
            source_id: source.id,
            name: ctx.redactor.redactDeep(source.name),
            last_success_at: worst.success,
            reason: worst.reason,
          },
        ]
      : [];
  });
}
