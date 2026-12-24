/** Hints to the agent of a run (docs/api/runs.md). */
import type { FastifyPluginAsync } from 'fastify';
import { runMessageInputSchema } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { parse } from '../errors.ts';
import { runSummary } from '../runs/common.ts';
import { listHints, sendHint, withdrawHint } from '../runs/messages.ts';
import { runService } from '../runs/service.ts';

type Id = { Params: { id: string } };
type Message = { Params: { id: string; message: string } };

const runMessages: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const service = runService(ctx);

  app.get<Id>('/api/runs/:id/messages', async (request) => listHints(ctx, request.params.id));

  app.post<Id>('/api/runs/:id/messages', async (request, reply) => {
    const input = parse(runMessageInputSchema, request.body);
    const owner = request.auth?.kind === 'session' && request.auth.user.role === 'owner';
    const { message, run } = sendHint(
      ctx,
      service,
      request.params.id,
      input,
      actorOf(request),
      owner,
    );
    return reply.status(201).send({ message, run: run && runSummary(run) });
  });

  app.delete<Message>('/api/runs/:id/messages/:message', async (request) => ({
    message: withdrawHint(ctx, service, request.params.id, request.params.message),
  }));
};

export default runMessages;
