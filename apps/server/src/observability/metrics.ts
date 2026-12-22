import { RUNNER_LOST_AFTER_MS } from '@werkbank/runner-core';
import { listBackups } from '../backup/files.ts';
import type { AppContext } from '../context.ts';
import { automationState } from '../runs/settings.ts';
import type { Target } from './provider.ts';

export function metricsText(ctx: AppContext, target?: Target) {
  const { config, repos } = ctx;
  const now = Date.now();
  const threshold = new Date(now - RUNNER_LOST_AFTER_MS).toISOString();
  const backup = listBackups(config.backupDir).find((b) => b.manifest.kind === 'auto');
  const runners = repos.runners.list().filter((r) => {
    if (!target) return true;
    const token = r.token_id && repos.apiTokens.get(r.token_id);
    return (
      token &&
      token.project_id === target.project &&
      (!token.expires_at || Date.parse(token.expires_at) > now)
    );
  });
  const online = runners.filter(
    (r) => r.status !== 'offline' && r.last_seen_at && r.last_seen_at > threshold,
  ).length;
  const since = new Date(now - 3600000).toISOString();
  const counts = ctx.db.$client
    .prepare(
      `
    SELECT count(*) FILTER(WHERE runs.status='queued') AS queued,
           count(*) FILTER(WHERE runs.status IN ('failed','timed_out') AND runs.finished_at>=@since) AS failures,
           count(*) FILTER(WHERE runs.exit_reason IN ('runner_lost','external_unknown') AND runs.finished_at>=@since) AS lost,
           avg((julianday(runs.finished_at)-julianday(runs.started_at))*86400)
             FILTER(WHERE runs.finished_at>=@since AND runs.finished_at>=runs.started_at) AS duration,
           count(*) FILTER(WHERE runs.finished_at>=@since) AS completed,
           count(*) FILTER(WHERE runs.started_at IS NOT NULL AND runs.finished_at>=@since) AS billable,
           count(*) FILTER(WHERE runs.started_at IS NOT NULL AND runs.finished_at>=@since AND EXISTS (
             SELECT 1 FROM budget_holds h JOIN cost_entries e ON e.hold_id=h.id
             WHERE h.attempt_id=runs.id AND e.kind='final'
           )) AS priced
      FROM runs JOIN cards ON cards.id=runs.card_id
      ${target ? 'WHERE cards.project_id=@project' : ''}
  `,
    )
    .get({ since, ...(target ? { project: target.project } : {}) }) as {
    queued: number;
    failures: number;
    lost: number;
    duration: number | null;
    completed: number;
    billable: number;
    priced: number;
  };
  const budget = target ? undefined : automationState(ctx);
  const metrics = {
    runners_online: online,
    runners_with_missing_heartbeat: runners.length - online,
    queued_runs: counts.queued,
    failed_runs_last_hour: counts.failures,
    completed_runs_last_hour: counts.completed,
    runs_lost_last_hour: counts.lost,
    mean_run_duration_seconds_last_hour: counts.duration,
    run_cost_coverage_ratio_last_hour: counts.priced > 0 ? counts.priced / counts.billable : null,
    spent_today_usd: budget?.spent_today_usd,
    budget_warning: budget && Number(budget.budget_warning),
    backup_enabled: Number(config.backupEnabled),
    last_backup_timestamp_seconds: backup
      ? Date.parse(backup.manifest.created_at) / 1000
      : target
        ? null
        : 0,
  };
  const labels = target ? `{runlane_project="${target.project}",service="${target.service}"}` : '';
  return Object.entries(metrics)
    .flatMap(([name, value]) =>
      value == null ? [] : [`# TYPE runlane_${name} gauge\nrunlane_${name}${labels} ${value}\n`],
    )
    .join('');
}
