/**
 * Webhook entry of the generic sync (SY-5): `POST /api/sync/hooks/:link` (public, signature checked by the connector)
 * and the routes that create, renew and remove the secret of a link. See `sync/webhooks.ts` for the rules.
 */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { actorOf } from '../auth/guard.ts';
import { findProject } from '../board/common.ts';
import { AppError } from '../errors.ts';
import { warnLog } from '../log.ts';
import { connectorResolverOf } from '../sync/engine/resolver.ts';
import { SyncWebhooks } from '../sync/webhooks.ts';
import { syncEngineOf } from './sync-engine.ts';

const HOOK_BODY_LIMIT = 1024 * 1024;
const webhooks = new WeakMap<object, SyncWebhooks>();

/** The webhook service of an app (for tests). */
export const syncWebhooksOf = (ctx: object): SyncWebhooks | undefined => webhooks.get(ctx);

type ProjectLink = { Params: { id: string; link: string } };

const syncHooks: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const log = warnLog(app.log);
  const service = new SyncWebhooks(ctx, {
    resolveConnector: connectorResolverOf(ctx),
    trigger: (linkId) => {
      // Only a pull of this link: the delivery's content is never applied.
      void syncEngineOf(ctx)
        ?.runLink(linkId)
        .catch((error: unknown) => log('Sync-Webhook: Lauf fehlgeschlagen', error));
    },
    log,
  });
  webhooks.set(ctx, service);
  app.addHook('onClose', async () => service.close());

  // The signature covers the raw bytes. The parser is local to this module.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

  const linkOf = (request: FastifyRequest & { params: { id: string; link: string } }) => {
    const project = findProject(ctx, request.params.id);
    const link = ctx.repos.syncLinks.get(request.params.link);
    if (!link || link.project_id !== project.id) {
      throw new AppError(404, 'sync.link_not_found', 'Die Verknüpfung gibt es nicht.');
    }
    return { project, link };
  };

  app.post<{ Params: { link: string } }>(
    '/api/sync/hooks/:link',
    {
      config: { public: true, rateLimit: { max: 600, timeWindow: '1 minute' } },
      bodyLimit: HOOK_BODY_LIMIT,
    },
    async (request, reply) => {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === 'string') headers[name] = value;
        else if (Array.isArray(value)) headers[name] = value.join(', ');
      }
      const body = Buffer.isBuffer(request.body) ? request.body.toString('utf8') : '';
      // Refusals throw one and the same 404; everything genuine gets the same answer.
      await service.receive(request.params.link, { headers, body });
      return reply.header('Cache-Control', 'no-store').status(202).send({ accepted: true });
    },
  );

  /** Returns the address and the secret to enter at the other system; the secret is shown only now. */
  app.post<ProjectLink>(
    '/api/projects/:id/sync-links/:link/webhook-secret',
    async (request, reply) => {
      const { project, link } = linkOf(request);
      const source = ctx.repos.syncSources.get(link.source_id);
      if (!source || !(await service.supports(source.connector, source.config))) {
        throw new AppError(
          409,
          'sync.webhook_unsupported',
          'Dieser Konnektor unterstützt keine Webhooks.',
        );
      }
      const { secret } = service.createSecret(link.id, actorOf(request));
      ctx.repos.auditLog.create({
        actor: actorOf(request),
        action: 'sync.webhook_secret_created',
        target: link.id,
        details: { project_id: project.id },
      });
      return reply
        .header('Cache-Control', 'no-store')
        .status(201)
        .send({ url: `${ctx.config.publicUrl}/api/v1/sync/hooks/${link.id}`, secret });
    },
  );

  app.delete<ProjectLink>(
    '/api/projects/:id/sync-links/:link/webhook-secret',
    async (request, reply) => {
      const { project, link } = linkOf(request);
      if (service.removeSecret(link.id, actorOf(request))) {
        ctx.repos.auditLog.create({
          actor: actorOf(request),
          action: 'sync.webhook_secret_removed',
          target: link.id,
          details: { project_id: project.id },
        });
      }
      return reply.status(204).send();
    },
  );
};

export default syncHooks;
