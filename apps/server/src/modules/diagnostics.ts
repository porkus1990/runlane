import type { FastifyPluginAsync, RouteShorthandOptions } from 'fastify';
import { exportDiagnostics, readDiagnostics } from '../diagnostics/report.ts';
import { staleSync } from '../diagnostics/sync-stale.ts';
import { idSchema } from '@runlane/shared';
import { z } from 'zod';
import { runnerHub } from '../runners/hub.ts';
import { AppError, parse } from '../errors.ts';

const diagnostics: FastifyPluginAsync = async (app) => {
  const limit = app.rateLimit({ max: 20, timeWindow: '1 minute' });
  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });
  const owner = {
    config: { ownerOnly: true },
    preHandler: async (request, reply) => limit.call(app, request, reply),
  } satisfies RouteShorthandOptions;

  const schema = z.object({ project_id: idSchema, runner_id: idSchema, request_id: z.uuid() });
  type Example = {
    ok: boolean;
    reason: 'ok' | 'git' | 'failed' | 'offline' | 'upgrade';
    checked_at: string;
  };
  const examples = new Map<string, { at: number; result: Promise<Example> }>();
  app.post('/api/diagnostics/example', owner, async (request) => {
    const { project_id, runner_id, request_id } = parse(schema, request.body);
    const { repos } = app.ctx;
    const project = repos.projects.get(project_id);
    const runner = repos.runners.get(runner_id);
    const token = runner?.token_id && repos.apiTokens.get(runner.token_id);
    if (
      !project ||
      project.archived ||
      !runner ||
      runner.kind !== 'remote' ||
      !token ||
      token.project_id !== project_id ||
      !token.scopes.includes('runner') ||
      (token.expires_at && Date.parse(token.expires_at) <= Date.now())
    ) {
      throw new AppError(403, 'runners.example_scope', 'Projektgebundenen Runner auswählen.');
    }
    const key = [project_id, runner_id, request_id].join('/');
    const now = Date.now();
    for (const [id, entry] of examples) if (now - entry.at > 60_000) examples.delete(id);
    const cached = examples.get(key);
    if (cached) return cached.result;
    if (examples.size >= 128)
      throw new AppError(429, 'runners.example_busy', 'Bitte später erneut versuchen.');
    const check = async (): Promise<Example> => {
      const hub = runnerHub(app.ctx);
      const tools = runner.capabilities.tools;
      const reason = !hub.isConnected(runner_id)
        ? 'offline'
        : !tools.includes('git')
          ? 'git'
          : !tools.includes('local-example')
            ? 'upgrade'
            : await hub.example(runner_id);
      return { ok: reason === 'ok', reason, checked_at: new Date().toISOString() };
    };
    const result = check();
    examples.set(key, { at: now, result });
    return result;
  });

  app.get('/api/diagnostics', owner, async () => {
    try {
      return await readDiagnostics(app.ctx);
    } catch {
      throw new AppError(500, 'common.internal', 'Interner Fehler.');
    }
  });
  // Read by the overview, so it has its own, more generous limit than the diagnostics.
  app.get('/api/diagnostics/sync', { config: { ownerOnly: true } }, async () => ({
    stale: staleSync(app.ctx),
  }));
  app.get('/api/diagnostics/export', owner, async () => {
    try {
      return exportDiagnostics(await readDiagnostics(app.ctx));
    } catch {
      throw new AppError(500, 'common.internal', 'Interner Fehler.');
    }
  });
};

export default diagnostics;
