/** Rule table and model lists of the model choice `auto` (PLAN 6.8). */
import type { FastifyPluginAsync } from 'fastify';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { findProject } from '../board/common.ts';
import { modelReport } from '../runs/model-report.ts';
import { actorOf } from '../auth/guard.ts';
import { parse } from '../errors.ts';
import {
  DEFAULT_RULES,
  defaultEntry,
  loadBuiltinModels,
  MODEL_AUTO_KEY,
  modelAutoConfig,
  modelAutoSchema,
} from '../runs/model-auto.ts';

const models: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  // Not awaited: see `loadBuiltinModels`.
  void loadBuiltinModels(ctx.config.dataDir).catch((error: unknown) =>
    app.log.warn({ err: error }, 'loading the executor models failed'),
  );

  app.get('/api/models/report', { config: { ownerOnly: true } }, async (request) => {
    const { project, days } = parse(
      z.strictObject({
        project: z.string().min(1).max(100),
        days: z.coerce.number().int().min(1).max(365).default(90),
      }),
      request.query,
    );
    const id = findProject(ctx, project).id;
    const since = new Date(Date.now() - days * 86400000).toISOString();
    return { project: id, since, ...modelReport(ctx.repos.runs.modelEvidence(id, since)) };
  });
  app.get('/api/models', async () => modelAutoConfig(ctx));

  /** Replaces the settings; a missing part goes back to the default. */
  app.put('/api/models', { config: { sessionOnly: true } }, async (request) => {
    const { rules, executors = {}, task_ranking } = parse(modelAutoSchema, request.body);
    // Only what differs is stored, so later defaults of an executor still arrive.
    const changed = Object.entries(executors).filter(
      ([id, entry]) => !isDeepStrictEqual(entry, defaultEntry(ctx, id)),
    );
    const value = {
      ...(task_ranking === false ? { task_ranking } : {}),
      ...(rules && !isDeepStrictEqual(rules, DEFAULT_RULES) ? { rules } : {}),
      ...(changed.length ? { executors: Object.fromEntries(changed) } : {}),
    };
    ctx.repos.settings.setValue(MODEL_AUTO_KEY, value);
    ctx.repos.auditLog.create({
      actor: actorOf(request),
      action: 'models.updated',
      target: null,
      details: value,
    });
    return modelAutoConfig(ctx);
  });
};

export default models;
