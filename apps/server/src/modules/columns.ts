/** Board columns (PLAN 5.2); the trigger is stored here and executed by the run service. */
import type { FastifyPluginAsync } from 'fastify';
import { columnUpdateSchema, type Column } from '@werkbank/shared';
import { actorOf, assertOwnerChange } from '../auth/guard.ts';
import { moveCard } from '../board/cards.ts';
import { findColumn, findProject, sortFor } from '../board/common.ts';
import { columnAddSchema, columnDeleteQuerySchema, positionSchema } from '../board/schemas.ts';
import { AppError, parse } from '../errors.ts';

type Id = { Params: { id: string } };

const columns: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const { repos, events } = ctx;

  const publish = (type: string, column: Column) =>
    events.publish({ type, project_id: column.project_id, data: { column } });

  app.get<Id>('/api/projects/:id/columns', async (request) => ({
    columns: repos.columns.listByProject(findProject(ctx, request.params.id).id),
  }));

  app.post<Id>('/api/projects/:id/columns', async (request, reply) => {
    const { after_id, before_id, ...input } = parse(columnAddSchema, request.body);
    const project = findProject(ctx, request.params.id);
    assertOwnerChange(request, undefined, input.trigger?.approval_level);
    const sort = sortFor(repos.columns.listByProject(project.id), { after_id, before_id });
    const column = repos.columns.create({ ...input, project_id: project.id, sort });
    publish('column.created', column);
    return reply.status(201).send({ column });
  });

  app.patch<Id>('/api/columns/:id', async (request) => {
    const patch = parse(columnUpdateSchema, request.body);
    const column = findColumn(ctx, request.params.id);
    if (Object.keys(patch).length === 0) return { column };
    if (patch.trigger !== undefined) {
      assertOwnerChange(request, column.trigger?.approval_level, patch.trigger?.approval_level);
    }
    const updated = repos.columns.update(column.id, patch as Partial<Column>)!;
    publish('column.updated', updated);
    return { column: updated };
  });

  app.post<Id>('/api/columns/:id/move', async (request) => {
    const position = parse(positionSchema, request.body);
    const column = findColumn(ctx, request.params.id);
    const siblings = repos.columns
      .listByProject(column.project_id)
      .filter((c) => c.id !== column.id);
    const updated = repos.columns.update(column.id, { sort: sortFor(siblings, position) })!;
    publish('column.updated', updated);
    return { column: updated };
  });

  app.delete<Id>('/api/columns/:id', async (request, reply) => {
    const { move_to } = parse(columnDeleteQuerySchema, request.query);
    const column = findColumn(ctx, request.params.id);
    const others = repos.columns.listByProject(column.project_id).filter((c) => c.id !== column.id);
    if (others.length === 0) {
      throw new AppError(409, 'board.last_column', 'Die letzte Spalte kann nicht gelöscht werden.');
    }
    const cards = repos.cards.search({ column_id: column.id });
    if (cards.length > 0) {
      if (!move_to) {
        throw new AppError(409, 'board.column_not_empty', 'In der Spalte liegen noch Karten.', {
          cards: cards.length,
          archived: cards.filter((c) => c.archived).length,
        });
      }
      if (!others.some((c) => c.id === move_to)) {
        throw new AppError(400, 'board.unknown_column', 'Diese Spalte gehört nicht zum Projekt.');
      }
      const actor = actorOf(request);
      for (const card of cards) {
        if (card.archived) {
          // Archived cards are restored to the end of their column, so only the column matters.
          repos.cards.update(card.id, { column_id: move_to });
        } else {
          moveCard(ctx, card.id, { column_id: move_to }, actor, 'column_deleted');
        }
      }
    }
    repos.columns.delete(column.id);
    events.publish({
      type: 'column.deleted',
      project_id: column.project_id,
      data: { id: column.id },
    });
    return reply.status(204).send();
  });
};

export default columns;
