/** Rule table and model lists of the model choice `auto` (PLAN 6.8). */
import type { FastifyPluginAsync } from 'fastify';
import { isDeepStrictEqual } from 'node:util';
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

  app.get('/api/models', async () => modelAutoConfig(ctx));

  /** Replaces the settings; a missing part goes back to the default. */
  app.put('/api/models', { config: { sessionOnly: true } }, async (request) => {
    const { rules, executors = {} } = parse(modelAutoSchema, request.body);
    // Only what differs is stored, so later defaults of an executor still arrive.
    const changed = Object.entries(executors).filter(
      ([id, entry]) => !isDeepStrictEqual(entry, defaultEntry(ctx, id)),
    );
    const value = {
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
