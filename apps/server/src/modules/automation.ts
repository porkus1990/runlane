import { sourceDetails } from '../automation/sources.ts';
import { decisionDetails } from '../automation/conventions.ts';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  automationPolicySchema,
  automationCommandSchema,
  type AutomationPolicy,
} from '@runlane/shared/automation';
import { actorOf } from '../auth/guard.ts';
import { findProject, findCard } from '../board/common.ts';
import { accounting, active, getPolicy, policyHash, stale, guard } from '../automation/store.ts';
import { savePolicy, command, commissionPlan, tick, next } from '../automation/service.ts';
import { parse } from '../errors.ts';
import { awaitingPickup } from '../automation/pickup.ts';
import { cardState, OWNER_RIGHTS, upcomingState } from '../automation/work-state.ts';
type ById = { Params: { id: string } };
/** What a member sees of the state on this page: the buttons of the card view decide themselves. */
const MEMBER_RIGHTS = { owner: false, develop: false, review: false, answer: false };
const owner = { config: { ownerOnly: true, sessionOnly: true } };
const session = { config: { sessionOnly: true } };
const canManage = (req: FastifyRequest) =>
  req.auth?.kind === 'session' && req.auth.user.role === 'owner';

const automation: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const db = ctx.repos.automation;
  function view(id: string, manage: boolean, proposal?: AutomationPolicy) {
    const current = getPolicy(ctx, id);
    if (proposal && current.version !== proposal.version) throw stale();
    const policy = proposal ?? current;
    const records = db.inProject(id);
    const intents = records.map((m) => m.intent);
    const assigned = records.filter((m) => active(m.intent));
    const unchanged = policyHash(current) === policyHash(policy);
    const preview = {
      existing: ctx.repos.cards.listByProject(id).filter((c) => !c.archived).length,
      active: assigned.length,
      eligible:
        !unchanged || policy.paused
          ? 0
          : assigned.filter((m) => {
              const c = ctx.repos.cards.get(m.card_id);
              return (
                c &&
                !m.intent.run_id &&
                !guard(ctx, m, c, policy) &&
                next(ctx, m, c, policy, true).effect === 'enqueue'
              );
            }).length,
    };
    return { policy, can_manage: manage, preview, intents };
  }
  app.get<ById>('/api/projects/:id/automation', session, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return view(findProject(ctx, req.params.id).id, canManage(req));
  });
  app.post<ById>('/api/projects/:id/automation/preview', owner, async (req) =>
    view(findProject(ctx, req.params.id).id, true, parse(automationPolicySchema, req.body)),
  );
  app.put<ById>('/api/projects/:id/automation', owner, async (req) => {
    const project = findProject(ctx, req.params.id);
    savePolicy(ctx, project, actorOf(req), parse(automationPolicySchema, req.body));
    return view(project.id, true);
  });
  const detail = (id: string, manage: boolean) => {
    const { card } = findCard(ctx, id);
    const step = ctx.repos.plans.stepForCard(card.id);
    const plan_id = step
      ? (ctx.repos.plans.revisions.get(step.revision_id)?.plan_id ?? null)
      : null;
    const m = db.byCard(card.id);
    const upcoming = m ? undefined : awaitingPickup(ctx, card.project_id).get(card.id);
    const cost = m && manage ? accounting(ctx, m.root_id) : null;
    return {
      plan_id,
      sources: sourceDetails(ctx, card),
      decision: decisionDetails(ctx, card),
      policy: getPolicy(ctx, card.project_id),
      can_manage: manage && card.agent_config.profile !== 'reviewer',
      intent: m?.intent ?? null,
      state: upcoming
        ? upcomingState(upcoming)
        : cardState(ctx, card, m, manage ? OWNER_RIGHTS : MEMBER_RIGHTS),
      cost,
    };
  };
  app.get<ById>('/api/cards/:id/automation', session, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return detail(req.params.id, canManage(req));
  });
  app.post<ById>('/api/cards/:id/automation', owner, async (req) => {
    const { card } = findCard(ctx, req.params.id);
    command(ctx, card.id, actorOf(req), parse(automationCommandSchema, req.body));
    sweep();
    return detail(card.id, true);
  });
  app.post<ById>('/api/plans/:id/automation', owner, async (req) => {
    const input = parse(
      z.strictObject({
        revision: z.number().int().positive(),
        policy_version: z.number().int().nonnegative(),
        operation_id: z.string().min(1).max(128),
      }),
      req.body,
    );
    const result = commissionPlan(
      ctx,
      req.params.id,
      actorOf(req),
      input.revision,
      input.policy_version,
      input.operation_id,
    );
    sweep();
    return result;
  });
  function sweep() {
    try {
      tick(ctx);
    } catch (err) {
      app.log.error({ err }, 'automation sweep failed');
    }
  }
  let timer: NodeJS.Timeout;
  let close: (() => void) | undefined;
  app.addHook('onReady', async () => {
    sweep();
    timer = setInterval(sweep, 1000);
    timer.unref();
    close = ctx.events.subscribe({
      close: () => {},
      send: (event) => {
        if (
          !event.project_id ||
          !['card.updated', 'card.moved', 'run.updated', 'run.finished'].includes(event.type)
        )
          return;
        const data = event.data as { card?: { id: string }; run?: { card_id: string } };
        const id = data.card?.id ?? data.run?.card_id;
        if (!id) return;
        const m = db.byCard(id);
        const at = new Date().toISOString();
        if (m?.due && m.due > at && m.intent.state !== 'paused') db.update(m.id, { due: at });
      },
    });
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    close?.();
  });
};
export default automation;
