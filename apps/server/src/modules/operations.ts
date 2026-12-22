import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { RUNNER_LOST_AFTER_MS } from '@werkbank/runner-core';
import { safeEqual } from '../auth/tokens.ts';
import { listBackups } from '../backup/files.ts';
import { AppError, parse } from '../errors.ts';
import { automationState } from '../runs/settings.ts';

const page = z.object({
  after: z
    .string()
    .regex(/^[A-Z0-9]{26}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
const operations: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const { config, repos } = ctx;
  const days = config.auditRetentionDays;
  if (days) {
    const prune = () => {
      try {
        const deleted = repos.auditLog.expire(new Date(Date.now() - days * 86400000).toISOString());
        if (deleted)
          repos.auditLog.create({
            action: 'audit.pruned',
            actor: 'system',
            details: { days, deleted },
          });
      } catch {
        app.log.error('Bereinigung des Audit-Protokolls fehlgeschlagen.');
      }
    };
    const timer = setInterval(prune, 86400000);
    timer.unref();
    app.addHook('onReady', async () => prune());
    app.addHook('onClose', async () => {
      clearInterval(timer);
    });
  }
  app.get('/api/audit-log/export', { config: { ownerOnly: true } }, async (request, reply) => {
    const { after, limit } = parse(page, request.query);
    const entries = repos.auditLog.page(after ?? '', limit);
    reply.header('Cache-Control', 'no-store');
    return {
      entries: ctx.redactor.redactDeep(entries),
      next: entries.length === limit ? entries.at(-1)?.id : null,
    };
  });
  if (!config.metricsToken) return;
  app.get('/metrics', async (request, reply) => {
    if (!safeEqual(request.headers.authorization ?? '', 'Bearer ' + config.metricsToken))
      throw new AppError(401, 'auth.required', 'Bitte anmelden.');
    const now = Date.now();
    const backup = listBackups(config.backupDir).find((b) => b.manifest.kind === 'auto');
    const online = repos.runners
      .list()
      .filter(
        (r) =>
          r.status !== 'offline' &&
          r.last_seen_at &&
          now - Date.parse(r.last_seen_at) < RUNNER_LOST_AFTER_MS,
      );
    const budget = automationState(ctx);
    const since = new Date(now - 3600000).toISOString();
    const counts = ctx.db.$client
      .prepare(
        `SELECT count(*) FILTER(WHERE status='queued') AS queued,
                count(*) FILTER(WHERE status IN ('failed','timed_out') AND finished_at>=?) AS failures,
                count(*) FILTER(WHERE exit_reason IN ('runner_lost','external_unknown') AND finished_at>=?) AS lost
           FROM runs`,
      )
      .get(since, since) as { queued: number; failures: number; lost: number };
    const metrics = {
      runners_online: online.length,
      queued_runs: counts.queued,
      failed_runs_last_hour: counts.failures,
      runs_lost_last_hour: counts.lost,
      spent_today_usd: budget.spent_today_usd,
      budget_warning: Number(budget.budget_warning),
      backup_enabled: Number(config.backupEnabled),
      last_backup_timestamp_seconds: backup ? Date.parse(backup.manifest.created_at) / 1000 : 0,
    };
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/plain; version=0.0.4; charset=utf-8')
      .send(
        Object.entries(metrics)
          .map(
            ([name, value]) =>
              '# TYPE runlane_' + name + ' gauge\nrunlane_' + name + ' ' + value + '\n',
          )
          .join(''),
      );
  });
};
export default operations;
