import { active as currentOrder, hash } from '../automation/store.ts';
import type { FastifyPluginAsync } from 'fastify';
import { isFinalStatus, type RunStatus } from '@runlane/shared';
import { packWork } from '@runlane/shared/workspace';
import { z } from 'zod';
import { parse } from '../errors.ts';
import { permissions, visible } from '../auth/access.ts';
import { cardRef } from '../board/common.ts';
import { classify, toCard } from '../board/inbox.ts';
import { runService } from '../runs/service.ts';
import { TRIGGER_JOB } from '../runs/triggers.ts';
import { awaitingPickup } from '../automation/pickup.ts';
import { cardState, mayAnswer, upcomingState, type Rights } from '../automation/work-state.ts';

/** Cross-project view. Column names and automation settings remain project-specific. */
const DUE_LOOKAHEAD_MS = 36 * 3_600_000;
const active = (status: RunStatus | null | undefined) => !!status && !isFinalStatus(status);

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
      // Only the browser knows where its day ends; a day and a half ahead covers every time zone.
      dueBefore:
        view === 'overview' ? new Date(Date.now() + DUE_LOOKAHEAD_MS).toISOString() : undefined,
    });
    const reasons = rows.some((row) => row.status === 'queued')
      ? runService(ctx).queueReasons(projects)
      : undefined;
    const pending = new Set(ctx.repos.jobs.listByType(TRIGGER_JOB).map((j) => j.payload.card_id));
    const withRepo = new Set(ctx.repos.projectRepos.list().map((r) => r.project_id));
    const all = ctx.repos.automation.inProjects([...projects.keys()]);
    const orders = new Map(
      all.filter((m) => currentOrder(m.intent)).map((m) => [m.card_id, m.intent]),
    );
    // A stopped order is no longer current, but its card still has a state.
    const mandates = new Map(all.map((m) => [m.card_id, m]));
    const upcoming = new Map(
      view === 'counts' ? [] : [...projects.keys()].flatMap((id) => [...awaitingPickup(ctx, id)]),
    );
    const readOnly =
      request.auth?.kind === 'token' && !request.auth.token.scopes.includes('api:write');
    const userId = request.auth?.kind === 'session' ? request.auth.user.id : null;
    const rightsOf = (project: string): Rights => {
      const p = permissions(ctx, request.auth, project).permissions;
      const owner = !readOnly && p.admin;
      return {
        owner,
        develop: !readOnly && p.edit,
        review: !readOnly && p.review,
        answer: owner,
      };
    };
    const stateOf = (id: string, project: string, queued?: Parameters<typeof cardState>[4]) => {
      const m = mandates.get(id);
      const next = m ? undefined : upcoming.get(id);
      if (next) return upcomingState(next);
      const card = m && ctx.repos.cards.get(id);
      if (!card) return null;
      const rights = rightsOf(project);
      if (!rights.answer && !readOnly) rights.answer = mayAnswer(ctx, card, userId);
      return cardState(ctx, card, m, rights, queued);
    };
    const cards = rows.map((row) => {
      const { id, project_id, title, role, status, trigger, kind } = row;
      const project = projects.get(project_id)!;
      const working = active(status);
      const queue = status === 'queued' ? reasons?.get(id) : undefined;
      const order = orders.get(id);
      const reason = queue?.queueReason ?? order?.reason;
      const runner =
        reason === 'offline'
          ? (ctx.repos.cards.get(id)?.agent_config.runner_selector?.runner_id ??
            project.defaults.runner ??
            ctx.repos.settings.getValue('default_runner'))
          : null;
      const causeKey =
        reason === 'offline' && runner
          ? 'runner:' + hash(runner).slice(0, 20)
          : reason === 'project_budget'
            ? 'project_budget:' + project.id
            : reason === 'budget' && queue
              ? 'budget'
              : reason === 'paused' && queue
                ? 'paused'
                : null;
      const missingRepo = kind === 'code' && !withRepo.has(project_id);
      const automatic =
        trigger?.on_enter === 'start_run' &&
        (!trigger.only_kinds || trigger.only_kinds.includes(kind));
      // Also cover existing boards that predate structured start events.
      const blocked =
        !working &&
        !pending.has(id) &&
        (row.lastAction === 'start_blocked' ||
          (!status &&
            automatic &&
            !!trigger.require_ready &&
            !row.scheduled &&
            (!row.has_body || missingRepo)));
      const state = view === 'counts' ? null : stateOf(id, project_id, queue?.queueReason);
      return {
        id,
        project_id,
        title,
        role,
        status,
        ...queue,
        ...(state ? { state } : {}),
        ...(causeKey ? { causeKey } : {}),
        ...(order
          ? {
              intentReason: order.reason,
              intentState: order.state,
              ...(order.next_at ? { intentNextAt: order.next_at } : {}),
            }
          : {}),
        blocked,
        pending: !working && pending.has(id),
        scheduled: !!row.scheduled,
        due_at: row.due_at,
        ref: cardRef(project, row),
        accepted: role === 'done' && !!row.accepted,
        missingRunner: blocked && kind === 'code' && !row.runner && !project.defaults.runner,
        hint:
          status === 'needs_input'
            ? row.question
            : row.unfinished
              ? row.missing
              : role === 'review'
                ? row.summary
                : null,
        missingBody: blocked && !row.has_body,
        missingRepo: blocked && missingRepo,
        ...(row.unfinished ? { unfinished: true } : {}),
        ...(row.gmailPending ? { gmailPending: true } : {}),
      };
    });
    const entries = cards.map(classify);
    const waiting = entries.filter((e) => e.bucket === 'waiting' && !active(e.status));
    if (view === 'counts')
      return {
        count: new Set(entries.filter((e) => e.bucket === 'action').map((e) => e.causeKey ?? e.id))
          .size,
        waiting_count: waiting.length,
        queued: cards.some((c) => c.status === 'queued'),
      };
    // Whether the caller may create cards in a project (never only hidden in the client).
    const rights = [...projects.keys()].map((id) => ({
      id,
      can_create: !readOnly && permissions(ctx, request.auth, id).permissions.edit,
    }));
    if (view === 'compact')
      return {
        rows: entries.slice(0, limit).map((e) => packWork(toCard(e))),
        next: cards.length > limit ? offset + limit : null,
        projects: rights,
      };
    if (view === 'overview') {
      // Apart from "needs you": a due date asks for no decision.
      const due = entries.filter((e) => e.due_at && e.role !== 'done');
      return {
        rows: entries
          .filter((e) => e.bucket === 'action' || active(e.status))
          .map((e) => packWork(toCard(e))),
        waiting: waiting.map((e) => packWork(toCard(e))),
        waiting_count: waiting.length,
        ...(due.length ? { due: due.map((e) => packWork(toCard(e))) } : {}),
        projects: rights,
      };
    }
    return {
      cards: entries.map(toCard),
      waiting: waiting.map(toCard),
      waiting_count: waiting.length,
      projects: rights,
    };
  });
};
export default workspace;
