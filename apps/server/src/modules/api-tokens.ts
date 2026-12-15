import type { FastifyPluginAsync } from 'fastify';
import { apiTokenCreateSchema, publicApiTokenSchema } from '@werkbank/shared';
import { actorOf } from '../auth/guard.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { notFound, parse } from '../errors.ts';

// Tokens can only be managed from a logged-in browser, never with another token.
const config = { ownerOnly: true };

const apiTokens: FastifyPluginAsync = async (app) => {
  const { repos } = app.ctx;

  app.get('/api/api-tokens', { config }, async () => ({
    tokens: repos.apiTokens.list().map((token) => publicApiTokenSchema.parse(token)),
  }));

  app.post('/api/api-tokens', { config }, async (request, reply) => {
    const input = parse(apiTokenCreateSchema, request.body);
    if (input.project_id && !repos.projects.get(input.project_id)) throw notFound();
    // The clear text is returned exactly once.
    const secret = randomToken('wb_');
    const token = repos.apiTokens.create({ ...input, hash: hashToken(secret) });
    repos.auditLog.create({
      actor: actorOf(request),
      action: 'api_token.created',
      target: token.id,
    });
    return reply.status(201).send({ token: publicApiTokenSchema.parse(token), secret });
  });

  app.delete<{ Params: { id: string } }>(
    '/api/api-tokens/:id',
    { config },
    async (request, reply) => {
      if (!repos.apiTokens.delete(request.params.id)) throw notFound();
      app.ctx.live.revoke('token', request.params.id);
      repos.auditLog.create({
        actor: actorOf(request),
        action: 'api_token.deleted',
        target: request.params.id,
      });
      return reply.status(204).send();
    },
  );
};

export default apiTokens;
