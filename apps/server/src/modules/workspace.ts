import type { FastifyPluginAsync } from 'fastify';
import { isFinalStatus } from '@werkbank/shared';
import { visible } from '../auth/access.ts';
import { cardRef } from '../board/common.ts';
import { runService } from '../runs/service.ts';
import { TRIGGER_JOB } from '../runs/triggers.ts';

/** Cross-project view. Column names and automation settings remain project-specific. */
const workspace: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.get('/api/workspace', async (request) => {
    const projects = new Map(
      ctx.repos.projects
        .list()
        .filter((p) => !p.archived && visible(ctx, request.auth, p.id))
        .map((p) => [p.id, p]),
    );
    const reasons = runService(ctx).queueReasons(projects);
    const pending = new Set(ctx.repos.jobs.listByType(TRIGGER_JOB).map((j) => j.payload.card_id));
    const withRepo = new Set(ctx.repos.projectRepos.list().map((r) => r.project_id));
    const cards = ctx.repos.cards.workspace([...projects.keys()]).map((row) => {
      const { id, project_id, title, role, status, trigger, kind } = row;
      const project = projects.get(project_id)!;
      const active = status && !isFinalStatus(status);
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
            trigger.require_ready &&
            !row.scheduled &&
            (!row.has_body || missingRepo)));
      return {
        id,
        project_id,
        title,
        role,
        status,
        ...(status === 'queued' && reasons.has(id) ? { queueReason: reasons.get(id) } : {}),
        blocked,
        pending: !active && pending.has(id),
        scheduled: !!row.scheduled,
        ref: cardRef(project, row),
        accepted: role === 'done' && !!row.accepted,
        missingRunner: blocked && kind === 'code' && !row.runner && !project.defaults.runner,
        hint: status === 'needs_input' ? row.question : role === 'review' ? row.summary : null,
        missingBody: blocked && !row.has_body,
        missingRepo: blocked && missingRepo,
      };
    });
    return { cards };
  });
};
export default workspace;
