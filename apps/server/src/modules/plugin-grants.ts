/** The owner releases plugin tools and connections per project (see `plugins/grants.ts`). */
import type { FastifyPluginAsync } from 'fastify';
import { pluginGrantSchema } from '@runlane/shared';
import { actorOf } from '../auth/guard.ts';
import { findProject } from '../board/common.ts';
import { AppError, parse } from '../errors.ts';

const pluginGrants: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.put<{ Params: { id: string } }>(
    '/api/projects/:id/plugin-grants',
    { config: { ownerOnly: true, sessionOnly: true } },
    async (request) => {
      const grant = parse(pluginGrantSchema.strict(), request.body);
      const project = findProject(ctx, request.params.id);
      if (grant.connections.some((id) => !ctx.repos.connections.get(id))) {
        throw new AppError(400, 'board.unknown_connection', 'Diese Verbindung gibt es nicht.');
      }
      const { plugin_grant: _old, ...rest } = project.defaults;
      const empty = grant.tools.length === 0 && grant.connections.length === 0;
      const updated = ctx.repos.projects.update(project.id, {
        defaults: empty ? rest : { ...rest, plugin_grant: grant },
      })!;
      ctx.repos.auditLog.create({
        actor: actorOf(request),
        action: 'project.plugin_grant_updated',
        target: project.id,
        details: { tools: grant.tools, connections: grant.connections },
      });
      ctx.events.publish({
        type: 'project.updated',
        project_id: project.id,
        data: { project: updated },
      });
      return { project: updated };
    },
  );
};

export default pluginGrants;
