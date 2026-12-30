import { automationMetrics } from '../automation/metrics.ts';
import { statfs, stat } from 'node:fs/promises';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { idSchema } from '@runlane/shared';
import { safeEqual } from '../auth/tokens.ts';
import { databasePathIn } from '@runlane/db';
import { backupHealth } from '../backup/state.ts';
import { recheckAccess } from '../auth/guard.ts';
import { readEnv } from '../env.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { metricsText } from '../observability/metrics.ts';
import { message, receiveAlerts } from '../observability/incidents.ts';
import {
  capabilities,
  loadTargets,
  range,
  readGrafana,
  readPrometheus,
  readQuery,
} from '../observability/provider.ts';
import { RETENTION_KEYS, retentionFor } from '../retention/service.ts';
import { renderSyncMetrics } from '../sync/engine/stats.ts';
import { renderWebhookMetrics } from '../sync/webhooks.ts';

const page = z.object({
  after: z
    .string()
    .regex(/^[A-Z0-9]{26}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
const ACTIVE_STATUSES = [
  'queued',
  'claimed',
  'preparing',
  'running',
  'awaiting_approval',
  'needs_input',
] as const;
const FINISHED_STATUSES = ['succeeded', 'failed', 'cancelled', 'timed_out'] as const;

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/** Gauge/counter lines for fixed enumerations only (no free text in labels). */
function family(name: string, type: 'gauge' | 'counter', samples: [string, number][]): string {
  return (
    '# TYPE ' +
    name +
    ' ' +
    type +
    '\n' +
    samples.map(([labels, value]) => name + labels + ' ' + value + '\n').join('')
  );
}

const operations: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const { config, repos } = ctx;
  app.get('/api/audit-log/export', { config: { ownerOnly: true } }, async (request, reply) => {
    const { after, limit } = parse(page, request.query);
    const entries = repos.auditLog.page(after ?? '', limit);
    reply.header('Cache-Control', 'no-store');
    return {
      entries: ctx.redactor.redactDeep(entries),
      next: entries.length === limit ? entries.at(-1)?.id : null,
    };
  });
  const targets = loadTargets(readEnv(process.env, 'OBSERVABILITY_TARGETS'), ctx);
  const active = (id: string) => {
    const project = repos.projects.get(id);
    return project && !project.archived ? project : undefined;
  };
  const targetFor = (id: string) => {
    const target = targets.get(id);
    if (!target || !active(id)) throw notFound();
    return target;
  };
  const projectParam = z.strictObject({ project: idSchema });
  const owner = {
    config: { ownerOnly: true, sessionOnly: true, rateLimit: { max: 60, timeWindow: '1 minute' } },
  };
  const bearer = (authorization: string | undefined, token: string | undefined) => {
    if (!token || !safeEqual(authorization ?? '', 'Bearer ' + token))
      throw new AppError(401, 'auth.required', 'Bitte anmelden.');
  };
  /** Instance-wide values that have no per-project form; added to the global `/metrics`. */
  const instanceMetrics = async () => {
    const now = Date.now();
    const health = backupHealth(ctx);
    const retention = retentionFor(ctx, { log: app.log }).stats();
    const retentionLines =
      '# TYPE runlane_retention_last_run_timestamp_seconds gauge\nrunlane_retention_last_run_timestamp_seconds ' +
      retention.lastRunSeconds +
      '\n# TYPE runlane_retention_deleted_total counter\n' +
      RETENTION_KEYS.map(
        (key) =>
          'runlane_retention_deleted_total{table="' + key + '"} ' + retention.deletedTotal[key],
      ).join('\n') +
      '\n';
    const rows = ctx.db.$client
      .prepare('SELECT status, count(*) AS n FROM runs GROUP BY status')
      .all() as { status: string; n: number }[];
    const byStatus = new Map(rows.map((r) => [r.status, r.n]));
    const oldest = ctx.db.$client
      .prepare(
        "SELECT min(CASE WHEN not_before IS NOT NULL AND not_before > created_at THEN not_before ELSE created_at END) AS t FROM runs WHERE status='queued' AND (not_before IS NULL OR not_before <= ?)",
      )
      .get(new Date(now).toISOString()) as { t: string | null };
    const oldestAge = oldest.t ? Math.max(0, (now - Date.parse(oldest.t)) / 1000) : 0;
    let disk = { free: 0, total: 0 };
    try {
      const s = await statfs(config.dataDir, { bigint: true });
      disk = { free: Number(s.bavail * s.bsize), total: Number(s.blocks * s.bsize) };
    } catch {
      // Reported as 0; readiness covers the failure.
    }
    const dbFile = databasePathIn(config.dataDir);
    const dbBytes = (await fileSize(dbFile)) + (await fileSize(dbFile + '-wal'));
    const loop = app.httpMetrics.eventLoop();
    const cpu = process.cpuUsage();
    const memory = process.memoryUsage();
    const extra =
      family('runlane_disk_free_bytes', 'gauge', [['', disk.free]]) +
      family('runlane_disk_total_bytes', 'gauge', [['', disk.total]]) +
      family('runlane_database_size_bytes', 'gauge', [['', dbBytes]]) +
      family('runlane_queue_oldest_age_seconds', 'gauge', [['', oldestAge]]) +
      family(
        'runlane_queue_length',
        'gauge',
        ACTIVE_STATUSES.map((st) => ['{status="' + st + '"}', byStatus.get(st) ?? 0]),
      ) +
      family(
        'runlane_runs_finished_total',
        'counter',
        FINISHED_STATUSES.map((st) => ['{status="' + st + '"}', byStatus.get(st) ?? 0]),
      ) +
      family('runlane_process_resident_memory_bytes', 'gauge', [['', memory.rss]]) +
      family('runlane_process_heap_used_bytes', 'gauge', [['', memory.heapUsed]]) +
      family('runlane_process_cpu_seconds_total', 'counter', [
        ['', (cpu.user + cpu.system) / 1e6],
      ]) +
      family('runlane_event_loop_delay_p99_seconds', 'gauge', [['', loop.p99]]) +
      family('runlane_event_loop_delay_max_seconds', 'gauge', [['', loop.max]]);
    return (
      family('runlane_backup_failed', 'gauge', [['', Number(health.failed)]]) +
      family('runlane_backup_hook_failed', 'gauge', [['', Number(health.hookFailed)]]) +
      retentionLines +
      renderSyncMetrics(ctx, now) +
      renderWebhookMetrics(ctx) +
      automationMetrics(ctx) +
      extra +
      app.httpMetrics.render()
    );
  };
  if (config.metricsToken || targets.size) {
    app.get('/metrics', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { project } = parse(projectParam.partial(), request.query);
      if (project) bearer(request.headers.authorization, targets.get(project)?.scrapeToken);
      else bearer(request.headers.authorization, config.metricsToken);
      const target = project ? targetFor(project) : undefined;
      const text = metricsText(ctx, target) + (target ? '' : await instanceMetrics());
      return reply.type('text/plain; version=0.0.4; charset=utf-8').send(text);
    });
  }
  app.get('/api/observability', owner, async (request, reply) => {
    parse(z.strictObject({}), request.query);
    reply.header('Cache-Control', 'no-store');
    return {
      targets: [...targets.values()]
        .filter(({ project }) => active(project))
        .map((target) => ({
          project: target.project,
          name: active(target.project)!.name,
          service: target.service,
          prometheus: target.prometheus ? capabilities.prometheus : [],
          grafana: target.grafana ? capabilities.grafana : [],
        })),
    };
  });
  app.get('/api/observability/:project/prometheus', owner, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { project } = parse(projectParam, request.params);
    const result = await readPrometheus(
      ctx,
      targetFor(project),
      parse(readQuery, request.query),
      (value) => reply.header('Retry-After', value),
    );
    recheckAccess(ctx, request);
    targetFor(project);
    return result;
  });
  app.get('/api/observability/:project/grafana', owner, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { project } = parse(projectParam, request.params);
    const input = parse(z.strictObject({ range }), request.query);
    const result = await readGrafana(ctx, targetFor(project), input.range, (value) =>
      reply.header('Retry-After', value),
    );
    recheckAccess(ctx, request);
    targetFor(project);
    return result;
  });
  if ([...targets.values()].some((target) => target.grafana)) {
    app.post(
      '/api/observability/:project/grafana/alerts',
      {
        bodyLimit: 65536,
        config: { public: true, rateLimit: { max: 60, timeWindow: '1 minute' } },
      },
      async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        const { project } = parse(projectParam, request.params);
        bearer(request.headers.authorization, targets.get(project)?.grafana?.contactToken);
        parse(z.strictObject({}), request.query);
        return receiveAlerts(ctx, targetFor(project), parse(message, request.body));
      },
    );
  }
};
export default operations;
