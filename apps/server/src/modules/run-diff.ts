/** Changes of a run: the runner uploads them, project members read them. */
import type { FastifyPluginAsync } from 'fastify';
import { DIFF_LIMITS } from '@runlane/shared/run-diff';
import { AppError } from '../errors.ts';
import { runDiffView, storeRunDiff } from '../runs/diff.ts';
import { getRun } from '../runs/state.ts';

type Id = { Params: { id: string } };

const runDiff: FastifyPluginAsync = async (app) => {
  const { ctx } = app;

  app.put<Id>(
    '/api/runs/:id/diff',
    { config: { scopes: ['runner'] }, bodyLimit: DIFF_LIMITS.bytes },
    async (request, reply) => {
      const token = request.auth?.kind === 'token' ? request.auth.token : null;
      const runner = token && ctx.repos.runners.list().find((r) => r.token_id === token.id);
      if (!runner) {
        throw new AppError(403, 'runners.token_required', 'Runner brauchen ein API-Token.');
      }
      storeRunDiff(ctx, runner.id, request.params.id, request.body);
      return reply.status(204).send();
    },
  );

  app.get<Id>('/api/runs/:id/diff', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return runDiffView(ctx, getRun(ctx, request.params.id));
  });
};

export default runDiff;
