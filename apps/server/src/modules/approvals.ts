/**
 * Approval API (AP 3.1): list and decide, the gate for the plugin gateway, and the expiry clock.
 * Deciding needs a browser session: no token, least of all one an agent can reach, may approve.
 */
import { projectRole } from '../auth/access.ts';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  approvalStatusSchema,
  idSchema,
  type Approval,
  type Card,
  type Project,
  type Run,
} from '@runlane/shared';
import { createApprovalService, decisionSchema, gateRequestSchema } from '../approvals/service.ts';
import { fourEyesState } from '../approvals/four-eyes.ts';
import { TTL_KEY, ttlHours, ttlSchema } from '../approvals/store.ts';
import { actorOf } from '../auth/guard.ts';
import { cardRef, findCard } from '../board/common.ts';
import { visibleProjects } from '../board/listing.ts';
import { AppError, parse } from '../errors.ts';
import { runOfToken } from '../mcp/access.ts';
import { GATE_PATH, runService, runSummary } from '../runs/service.ts';

const TICK_MS = 30_000;

const listSchema = z.object({
  status: approvalStatusSchema.optional(),
  /** Card id or reference such as `DEMO-3`. */
  card: z.string().optional(),
  /** Pending ones and those of paused runs: what still needs the owner. */
  open: z.enum(['1']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const settingsSchema = z.object({ ttl_hours: ttlSchema });
const takeSchema = z.object({ approval_id: idSchema });

type Id = { Params: { id: string } };

const approvals: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const service = createApprovalService(ctx);
  const runs = runService(ctx);

  let timer: NodeJS.Timeout | undefined;
  const tick = () => {
    try {
      service.expire();
    } catch (error) {
      app.log.error({ err: error }, 'approval expiry failed');
    }
  };
  app.addHook('onReady', async () => {
    tick();
    timer = setInterval(tick, TICK_MS);
    timer.unref();
  });
  app.addHook('preClose', async () => clearInterval(timer));

  /** The approval with its card; `paused`: expired while its run still waits. */
  const present = (
    approval: Approval,
    card: Card,
    project: Project,
    run: Run | undefined,
    request?: FastifyRequest,
  ) => {
    return {
      ...approval,
      can_decide:
        request?.auth?.kind === 'session' &&
        (request.auth.user.role === 'owner' ||
          ['lead', 'reviewer'].includes(projectRole(ctx, request.auth, project.id) ?? '')),
      four_eyes_blocked:
        request?.auth?.kind === 'session' &&
        approval.status === 'pending' &&
        !!run &&
        fourEyesState(ctx, project, run, actorOf(request)).blocked,
      paused: approval.status === 'expired' && run?.status === 'awaiting_approval',
      card: { id: card.id, ref: cardRef(project, card), title: card.title },
      project: { slug: project.slug, name: project.name },
    };
  };

  const view = (approval: Approval, request?: FastifyRequest) => {
    const { card, project } = findCard(ctx, approval.card_id);
    return present(approval, card, project, ctx.repos.runs.get(approval.run_id), request);
  };

  app.get('/api/approvals', async (request) => {
    const { status, card, open, limit } = parse(listSchema, request.query);
    const cardId = card === undefined ? undefined : findCard(ctx, card).card.id;
    const found = ctx.repos.approvals
      .page({
        status,
        card_id: cardId,
        open: !!open,
        visible_projects: visibleProjects(ctx, request.auth),
        limit,
      })
      .map((row) => present(row.approval, row.card, row.project, row.run, request));
    return { approvals: found };
  });

  app.get<Id>('/api/approvals/:id', async (request) => ({
    approval: view(service.get(request.params.id), request),
  }));

  app.post<Id>('/api/approvals/:id/decision', { config: { ownerOnly: true } }, async (request) => {
    const decision = parse(decisionSchema, request.body);
    return { approval: view(service.decide(request.params.id, decision, actorOf(request))) };
  });

  app.post<Id>('/api/approvals/:id/resume', { config: { ownerOnly: true } }, async (request) => ({
    run: runSummary(service.resume(request.params.id, actorOf(request))),
  }));

  app.get('/api/approval-settings', async () => ({ ttl_hours: ttlHours(ctx) }));

  app.patch('/api/approval-settings', { config: { ownerOnly: true } }, async (request) => {
    const { ttl_hours } = parse(settingsSchema, request.body);
    ctx.repos.settings.setValue(TTL_KEY, ttl_hours);
    ctx.repos.auditLog.create({
      actor: actorOf(request),
      action: 'approval.settings_updated',
      target: null,
      details: { ttl_hours },
    });
    return { ttl_hours };
  });

  /** The run behind the run token of the plugin gateway. */
  const gatewayRun = (request: FastifyRequest) => {
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    const run = runOfToken(ctx, token);
    if (!run) throw new AppError(401, 'auth.required', 'Bitte anmelden.');
    return runs.get(run.id);
  };

  app.post(`${GATE_PATH}/request`, { config: { public: true } }, async (request) =>
    service.gate(gatewayRun(request), parse(gateRequestSchema, request.body)),
  );

  app.post(`${GATE_PATH}/take`, { config: { public: true } }, async (request) => {
    const run = gatewayRun(request);
    return service.take(run, parse(takeSchema, request.body).approval_id);
  });
};

export default approvals;
