import { claudeLogin } from '../connections/claude-login.ts';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { connectionCreateSchema, GRAPH_CONNECTION_TYPE, jsonRecordSchema } from '@werkbank/shared';
import { actorOf } from '../auth/guard.ts';
import { codexLogin } from '../connections/codex-login.ts';
import { AppError, parse } from '../errors.ts';

// Secrets are only managed from a logged-in browser, never with an API token.
const config = { ownerOnly: true };

// Pasted tokens often carry whitespace; very short values could not be redacted.
const secret = z.string().trim().min(8).max(4096);
const createSchema = connectionCreateSchema.extend({
  type: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
  name: z.string().trim().min(1).max(100),
  secret: secret.optional(),
});
// Local shim until packages/shared has it (docs/handoff/1.3.md).
const updateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  config: jsonRecordSchema.optional(),
  secret: secret.optional(),
});

type ById = { Params: { id: string } };

function assertGeneric(type: string) {
  if (
    [
      GRAPH_CONNECTION_TYPE,
      'github_app',
      'automation_webhook',
      'slack',
      'teams',
      'discord',
    ].includes(type)
  )
    throw new AppError(
      403,
      'connections.managed',
      'Diese Verbindung wird in ihrer eigenen Einstellung verwaltet.',
    );
}

const connections: FastifyPluginAsync = async (app) => {
  const service = app.ctx.connections;
  const { failed } = service.registerSecrets();
  if (failed > 0) {
    app.log.warn(
      `${failed} gespeicherte Geheimnisse lassen sich nicht entschlüsseln. Stimmt der Tresor-Schlüssel?`,
    );
  }

  app.get('/api/connections', { config }, async (request) => ({
    connections: service
      .list()
      .filter(
        (connection) =>
          connection.type !== GRAPH_CONNECTION_TYPE ||
          (request.auth?.kind === 'session' &&
            connection.config['owner_id'] === request.auth.user.id),
      ),
  }));

  app.get(
    '/api/connections/claude-login',
    { config: { ...config, rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const embedded = app.ctx.repos.runners
        .list()
        .some(
          (r) =>
            r.kind === 'embedded' &&
            r.status !== 'offline' &&
            r.capabilities.executors.includes('claude-code'),
        );
      return { status: embedded ? await claudeLogin() : 'unknown' };
    },
  );
  app.get(
    '/api/connections/codex-login',
    { config: { ...config, rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const runner = app.ctx.repos.runners
        .list()
        .find(
          (r) =>
            r.kind === 'embedded' &&
            r.status !== 'offline' &&
            r.capabilities.executors.includes('codex-cli'),
        );
      if (!runner) return { status: 'unavailable' };
      return { status: await codexLogin(), name: runner.name, wsl: !!process.env.WSL_DISTRO_NAME };
    },
  );

  app.post('/api/connections', { config }, async (request, reply) => {
    const input = parse(createSchema, request.body);
    assertGeneric(input.type);
    const connection = service.create(input, actorOf(request));
    return reply.status(201).send({ connection });
  });

  app.patch<ById>('/api/connections/:id', { config }, async (request) => {
    assertGeneric(service.get(request.params.id).type);
    return {
      connection: service.update(
        request.params.id,
        parse(updateSchema, request.body),
        actorOf(request),
      ),
    };
  });

  app.delete<ById>('/api/connections/:id', { config }, async (request, reply) => {
    assertGeneric(service.get(request.params.id).type);
    service.delete(request.params.id, actorOf(request));
    return reply.status(204).send();
  });

  app.post<ById>(
    '/api/connections/:id/check',
    { config: { ...config, rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request) => {
      assertGeneric(service.get(request.params.id).type);
      return service.check(request.params.id, actorOf(request));
    },
  );
};

export default connections;
