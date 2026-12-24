/**
 * Retention framework (HD-1, DECISIONS E-03): per-table periods, all off by default. Deletion
 * runs in short batches (one transaction each) with a pause in between and a time limit per
 * pass, so writers are never blocked for long. State for the metrics is kept per context.
 */
import type { RetentionTable } from '@runlane/db';
import type { AppContext } from '../context.ts';
import { exportAuditBatch } from './export.ts';
import { findAttachmentOrphans, removeAttachmentOrphans, watchRunFiles } from './attachments.ts';
import { findExpiredCallLogs, removeCallLogs, tightenCallLogs } from './plugin-calls.ts';

export const RETENTION_KEYS = [
  'run_events',
  'card_events',
  'runs',
  'audit_log',
  'sessions',
  'notification_deliveries',
  'sync_runs',
  'sync_conflicts',
  'event_marks',
  'plugin_call_files',
  'attachment_files',
  'attachment_rows',
] as const;
export type RetentionKey = (typeof RETENTION_KEYS)[number];
export type RetentionCounts = Record<RetentionKey, number>;

const DAY_MS = 86_400_000;
/** After this many deleted rows the WAL is truncated (and the file compacted if enabled). */
const LARGE_DELETE = 10_000;

export interface RetentionOptions {
  log: { error(object: object, message: string): void };
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  batchSize?: number;
  pauseMs?: number;
  /** Time limit of one pass; the rest follows in the next pass. */
  maxMs?: number;
}

const empty = (): RetentionCounts => ({
  run_events: 0,
  card_events: 0,
  runs: 0,
  audit_log: 0,
  sessions: 0,
  notification_deliveries: 0,
  sync_runs: 0,
  sync_conflicts: 0,
  event_marks: 0,
  plugin_call_files: 0,
  attachment_files: 0,
  attachment_rows: 0,
});

export interface RetentionStats {
  lastRunSeconds: number;
  deletedTotal: RetentionCounts;
}

export function createRetention(ctx: AppContext, options: RetentionOptions) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const batch = options.batchSize ?? 1000;
  const pause = options.pauseMs ?? 20;
  const maxMs = options.maxMs ?? 5 * 60_000;
  const cfg = ctx.config.retention;
  const repo = ctx.repos.retention;
  const stats: RetentionStats = { lastRunSeconds: 0, deletedTotal: empty() };
  let running = false;

  const cutoff = (days: number) => new Date(now() - days * DAY_MS).toISOString();
  const periods = (): { key: RetentionTable; days: number }[] =>
    [
      { key: 'run_events' as const, days: cfg.runEventsDays },
      { key: 'card_events' as const, days: cfg.cardEventsDays },
      { key: 'runs' as const, days: cfg.runsDays },
      { key: 'audit_log' as const, days: ctx.config.auditRetentionDays ?? 0 },
    ].filter((p) => p.days > 0);

  /** What a pass would delete now; nothing is changed. */
  function preview(): RetentionCounts {
    const counts = empty();
    for (const { key, days } of periods()) {
      const before = cutoff(days);
      counts[key] = repo.count(key, before);
      if (key === 'runs') counts.run_events += repo.countEventsOfExpiredRuns(before);
    }
    counts.sessions = repo.count('sessions', new Date(now()).toISOString());
    counts.event_marks = ctx.repos.eventMarks.countExpired(new Date(now()).toISOString());
    for (const { statuses, before } of deliveryPeriods()) {
      counts.notification_deliveries += ctx.repos.notificationDeliveries.countExpired(
        statuses,
        before,
      );
    }
    if (cfg.syncRunsDays > 0) {
      counts.sync_runs = ctx.repos.syncRuns.countExpired(cutoff(cfg.syncRunsDays));
      counts.sync_conflicts = ctx.repos.syncConflicts.countExpired(cutoff(cfg.syncRunsDays * 3));
    }
    counts.plugin_call_files = findExpiredCallLogs(ctx, cfg.pluginCallsDays, now()).length;
    const orphans = findAttachmentOrphans(ctx, now());
    counts.attachment_files = orphans.files.length;
    counts.attachment_rows = orphans.rows.length;
    return counts;
  }

  /**
   * Delivery log (HA-4): `sent` rows after the period, `failed` and `dead` ones after three times
   * as long (they are what an operator looks for). Rows still `pending` are never deleted.
   */
  const deliveryPeriods = (): { statuses: ('sent' | 'failed' | 'dead')[]; before: string }[] => {
    const days = cfg.notificationsDays;
    if (days <= 0) return [];
    return [
      { statuses: ['sent'], before: cutoff(days) },
      { statuses: ['failed', 'dead'], before: cutoff(days * 3) },
    ];
  };

  /** Batched deletion; `step` deletes one batch and returns the rows removed. */
  async function loop(step: () => number, deadline: number): Promise<number> {
    let total = 0;
    for (;;) {
      const n = step();
      total += n;
      if (n < batch || now() >= deadline) return total;
      await sleep(pause);
    }
  }

  async function auditBatches(before: string, deadline: number): Promise<number> {
    const dir = cfg.auditExportDir;
    if (!dir) return loop(() => repo.deleteBatch('audit_log', before, batch), deadline);
    return loop(() => {
      const rows = repo.auditBatch(before, batch);
      if (rows.length === 0) return 0;
      // A failed export throws here: nothing of this batch is deleted.
      exportAuditBatch(ctx, dir, rows, new Date(now()));
      repo.deleteAuditIds(rows.map((r) => r.id));
      return rows.length;
    }, deadline);
  }

  /** One pass over all tables. Errors per table are logged and do not stop the others. */
  async function run(): Promise<RetentionCounts> {
    const deleted = empty();
    if (running) return deleted;
    running = true;
    const deadline = now() + maxMs;
    const attempt = async (name: string, work: () => Promise<void>) => {
      try {
        await work();
      } catch (err) {
        options.log.error({ err, table: name }, 'Aufbewahrung: Bereinigung fehlgeschlagen.');
      }
    };
    try {
      for (const { key, days } of periods()) {
        const before = cutoff(days);
        await attempt(key, async () => {
          if (key === 'audit_log') deleted[key] += await auditBatches(before, deadline);
          else if (key === 'runs') {
            const removeFiles = watchRunFiles(ctx);
            deleted.run_events += await loop(
              () => repo.deleteEventsOfExpiredRuns(before, batch),
              deadline,
            );
            deleted.runs += await loop(() => repo.deleteBatch('runs', before, batch), deadline);
            deleted.attachment_files += removeFiles();
          } else deleted[key] += await loop(() => repo.deleteBatch(key, before, batch), deadline);
        });
      }
      await attempt('sessions', async () => {
        const at = new Date(now()).toISOString();
        deleted.sessions += await loop(() => repo.deleteBatch('sessions', at, batch), deadline);
      });
      // Expired marks of processed webhook and Stripe events.
      await attempt('event_marks', async () => {
        const at = new Date(now()).toISOString();
        deleted.event_marks += await loop(
          () => ctx.repos.eventMarks.deleteExpired(at, batch),
          deadline,
        );
      });
      await attempt('notification_deliveries', async () => {
        for (const { statuses, before } of deliveryPeriods()) {
          deleted.notification_deliveries += await loop(
            () => ctx.repos.notificationDeliveries.deleteExpired(statuses, before, batch),
            deadline,
          );
        }
      });
      // Sync log (SY-2): finished runs after the period, resolved conflicts after three times as
      // long (like the delivery log). Open conflicts and running runs are never deleted.
      await attempt('sync', async () => {
        if (cfg.syncRunsDays <= 0) return;
        const runsBefore = cutoff(cfg.syncRunsDays);
        const conflictsBefore = cutoff(cfg.syncRunsDays * 3);
        deleted.sync_runs += await loop(
          () => ctx.repos.syncRuns.deleteExpired(runsBefore, batch),
          deadline,
        );
        deleted.sync_conflicts += await loop(
          () => ctx.repos.syncConflicts.deleteExpired(conflictsBefore, batch),
          deadline,
        );
      });
      // After the runs: files of deleted runs go in the same pass.
      await attempt('plugin_call_files', async () => {
        deleted.plugin_call_files += removeCallLogs(
          findExpiredCallLogs(ctx, cfg.pluginCallsDays, now()),
        );
        tightenCallLogs(ctx.config.dataDir);
      });
      if (cfg.orphanAttachments) {
        await attempt('attachments', async () => {
          const removed = removeAttachmentOrphans(ctx, findAttachmentOrphans(ctx, now()));
          deleted.attachment_files += removed.files;
          deleted.attachment_rows += removed.rows;
        });
      }
      const total = RETENTION_KEYS.reduce((sum, k) => sum + deleted[k], 0);
      if (total >= LARGE_DELETE) {
        await attempt('compact', async () => {
          const client = ctx.db.$client;
          client.pragma('wal_checkpoint(TRUNCATE)');
          if (cfg.vacuum) client.exec('VACUUM');
        });
      }
      for (const k of RETENTION_KEYS) stats.deletedTotal[k] += deleted[k];
      stats.lastRunSeconds = Math.floor(now() / 1000);
      // Only the numbers; never the content of what was deleted.
      if (RETENTION_KEYS.some((k) => deleted[k] > 0)) {
        ctx.repos.auditLog.create({
          action: 'retention.pruned',
          actor: 'system',
          details: { ...deleted },
        });
      }
      return deleted;
    } finally {
      running = false;
    }
  }

  return { run, preview, stats: () => stats };
}

export type Retention = ReturnType<typeof createRetention>;

const services = new WeakMap<AppContext, Retention>();
export function retentionFor(ctx: AppContext, options: RetentionOptions): Retention {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = createRetention(ctx, options)));
  return service;
}

/** True when no period is configured although the data may be large (diagnostics notice). */
export function retentionMissing(ctx: AppContext): boolean {
  const c = ctx.config;
  if (c.retention.runEventsDays || c.retention.cardEventsDays || c.retention.runsDays) return false;
  if (c.auditRetentionDays) return false;
  const client = ctx.db.$client;
  const pages = client.pragma('page_count', { simple: true }) as number;
  const size = client.pragma('page_size', { simple: true }) as number;
  if (pages * size > 1024 ** 3) return true;
  return ctx.repos.retention.countRows('run_events') > 1_000_000;
}
