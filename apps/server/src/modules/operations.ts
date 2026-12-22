import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { idSchema } from '@werkbank/shared';
import { safeEqual } from '../auth/tokens.ts';
import { recheckAccess } from '../auth/guard.ts';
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
  const targets = loadTargets(process.env['WERKBANK_OBSERVABILITY_TARGETS'], ctx);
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
  if (config.metricsToken || targets.size) {
    app.get('/metrics', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { project } = parse(projectParam.partial(), request.query);
      if (project) bearer(request.headers.authorization, targets.get(project)?.scrapeToken);
      else bearer(request.headers.authorization, config.metricsToken);
      const target = project ? targetFor(project) : undefined;
      return reply.type('text/plain; version=0.0.4; charset=utf-8').send(metricsText(ctx, target));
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
