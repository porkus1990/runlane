import type { FastifyPluginAsync } from 'fastify';
import { isFinalStatus } from '@werkbank/shared';
import { attention, packWork } from '@werkbank/shared/workspace';
import { z } from 'zod';
import { parse } from '../errors.ts';
import { visible } from '../auth/access.ts';
import { cardRef } from '../board/common.ts';
import { runService } from '../runs/service.ts';
import { TRIGGER_JOB } from '../runs/triggers.ts';

/** Cross-project view. Column names and automation settings remain project-specific. */
const workspace: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.get('/api/workspace', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const { view, offset, limit } = parse(
      z.object({
        view: z.enum(['compact', 'counts', 'overview']).optional(),
        limit: z.coerce.number().int().min(1).max(1000).default(500),
        offset: z.coerce.number().int().min(0).max(1e8).default(0),
      }),
      request.query,
    );
    const projects = new Map(
      ctx.repos.projects
        .list()
        .filter((p) => !p.archived && visible(ctx, request.auth, p.id))
        .map((p) => [p.id, p]),
    );
    const rows = ctx.repos.cards.workspace([...projects.keys()], {
      ...(view === 'compact' ? { page: { offset, limit: limit + 1 } } : {}),
      counts: view === 'counts',
      actionable: view === 'counts' || view === 'overview',
    });
    const reasons = rows.some((row) => row.status === 'queued')
      ? runService(ctx).queueReasons(projects)
      : undefined;
    const pending = new Set(ctx.repos.jobs.listByType(TRIGGER_JOB).map((j) => j.payload.card_id));
    const withRepo = new Set(ctx.repos.projectRepos.list().map((r) => r.project_id));
    const cards = rows.map((row) => {
      const { id, project_id, title, role, status, trigger, kind } = row;
      const project = projects.get(project_id)!;
      const active = status && !isFinalStatus(status);
      const queueReason = status === 'queued' ? reasons?.get(id) : undefined;
      const missingRepo = kind === 'code' && !withRepo.has(project_id);
      const automatic =
        trigger?.on_enter === 'start_run' &&
        (!trigger.only_kinds || trigger.only_kinds.includes(kind));
      // Also cover existing boards that predate structured start events.
      const blocked =
        !active &&
        !pending.has(id) &&
        (row.lastAction === 'start_blocked' ||
          (!status &&
            automatic &&
            !!trigger.require_ready &&
            !row.scheduled &&
            (!row.has_body || missingRepo)));
      return {
        id,
        project_id,
        title,
        role,
        status,
        ...(queueReason ? { queueReason } : {}),
        blocked,
        pending: !active && pending.has(id),
        scheduled: !!row.scheduled,
        ref: cardRef(project, row),
        accepted: role === 'done' && !!row.accepted,
        missingRunner: blocked && kind === 'code' && !row.runner && !project.defaults.runner,
        hint: status === 'needs_input' ? row.question : role === 'review' ? row.summary : null,
        missingBody: blocked && !row.has_body,
        missingRepo: blocked && missingRepo,
        ...(row.gmailPending ? { gmailPending: true } : {}),
      };
    });
    if (view === 'counts')
      return {
        count: cards.filter(attention).length,
        queued: cards.some((c) => c.status === 'queued'),
      };
    if (view === 'compact')
      return {
        rows: cards.slice(0, limit).map(packWork),
        next: cards.length > limit ? offset + limit : null,
      };
    if (view === 'overview')
      return {
        rows: cards
          .filter((card) => attention(card) || (card.status && !isFinalStatus(card.status)))
          .map(packWork),
      };
    return { cards };
  });
};
export default workspace;
