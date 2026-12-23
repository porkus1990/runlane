import type { FastifyPluginAsync } from 'fastify';
import { createRepositories } from '@runlane/db';
import { apiTokenCreateSchema, publicApiTokenSchema } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { resolveExpiry } from '../auth/token-policy.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { AppError, notFound, parse } from '../errors.ts';

// Tokens can only be managed from a logged-in browser, never with another token.
const config = { ownerOnly: true };

const apiTokens: FastifyPluginAsync = async (app) => {
  const { repos } = app.ctx;

  app.get('/api/api-tokens', { config }, async () => ({
    tokens: repos.apiTokens.list().map((token) => publicApiTokenSchema.parse(token)),
  }));

  app.post('/api/api-tokens', { config }, async (request, reply) => {
    const { allow_global, ...input } = parse(apiTokenCreateSchema, request.body);
    if (
      app.ctx.config.team &&
      input.scopes.includes('runner') &&
      (!input.project_id || !input.expires_at || Date.parse(input.expires_at) <= Date.now())
    ) {
      throw new AppError(
        400,
        'runners.team_scope',
        'Team-Runner brauchen Projekt und Ablaufdatum.',
      );
    }
    if (input.project_id && !repos.projects.get(input.project_id)) throw notFound();
    if (input.scopes.includes('runner') && input.project_id === null && allow_global !== true) {
      throw new AppError(
        400,
        'runners.global_confirmation',
        'Globalen Runner-Zugriff ausdrücklich bestätigen.',
      );
    }
    // One-time worker tokens come from `POST /api/runners/worker-tokens` only (HW-1).
    if (input.scopes.includes('worker')) {
      throw new AppError(
        400,
        'runners.token_worker_scope',
        'Worker-Tokens stellt nur der Server für einen Lauf aus.',
      );
    }
    // The clear text is returned exactly once.
    const secret = randomToken('rl_');
    const ownerSession = request.auth?.kind === 'session' && request.auth.user.role === 'owner';
    const expires_at = resolveExpiry(app.ctx.config, input, ownerSession);
    const { confirm_global_write: _confirmed, ...fields } = input;
    const token = repos.apiTokens.create({ ...fields, expires_at, hash: hashToken(secret) });
    // Binding, scopes and expiry are recorded; the token value never is.
    repos.auditLog.create({
      actor: actorOf(request),
      action: 'api_token.created',
      target: token.id,
      details: {
        project_id: token.project_id,
        scopes: token.scopes,
        expires_at: token.expires_at,
      },
    });
    return reply
      .header('Cache-Control', 'no-store')
      .status(201)
      .send({ token: publicApiTokenSchema.parse(token), secret });
  });

  app.post<{ Params: { id: string } }>(
    '/api/api-tokens/:id/rotate',
    { config },
    async (request, reply) => {
      const { id } = request.params;
      const secret = randomToken('wb_');
      const token = app.ctx.db.transaction(
        (tx) => {
          const { apiTokens, auditLog } = createRepositories(tx);
          const old = apiTokens.get(id);
          if (!old || (old.expires_at !== null && Date.parse(old.expires_at) <= Date.now()))
            throw notFound();
          if (old.scopes.includes('runner'))
            throw new AppError(
              422,
              'runners.repair_required',
              'Runner-Zugang über die Gerätekopplung erneuern.',
            );
          const updated = apiTokens.update(id, { hash: hashToken(secret), last_used_at: null })!;
          auditLog.create({ actor: actorOf(request), action: 'api_token.rotated', target: id });
          return updated;
        },
        { behavior: 'immediate' },
      );
      app.ctx.live.revoke('token', id);
      return reply
        .header('Cache-Control', 'no-store')
        .send({ token: publicApiTokenSchema.parse(token), secret });
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/api-tokens/:id',
    { config },
    async (request, reply) => {
      const existing = repos.apiTokens.get(request.params.id);
      if (!existing || !repos.apiTokens.delete(request.params.id)) throw notFound();
      app.ctx.live.revoke('token', request.params.id);
      repos.auditLog.create({
        actor: actorOf(request),
        action: 'api_token.deleted',
        target: request.params.id,
        details: { project_id: existing.project_id, expires_at: existing.expires_at },
      });
      return reply.status(204).send();
    },
  );
};

export default apiTokens;
