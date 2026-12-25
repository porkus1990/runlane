/** `POST /api/projects/:id/cards/bulk`; the logic lives in `board/bulk.ts`. */
import type { FastifyPluginAsync } from 'fastify';
import { actorOf } from '../auth/guard.ts';
import { bulkChange, bulkSchema } from '../board/bulk.ts';
import { findProject } from '../board/common.ts';
import { parse } from '../errors.ts';

const bulk: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.post<{ Params: { id: string } }>('/api/projects/:id/cards/bulk', async (request) => {
    const { ids, action } = parse(bulkSchema, request.body);
    const project = findProject(ctx, request.params.id);
    return { results: bulkChange(ctx, project, ids, action, actorOf(request)) };
  });
};

export default bulk;
