import type { Card } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { dispatchPlan, planError, pauseKey } from '../planning/dispatch.ts';
import { handoffGraph } from '../planning/handoffs.ts';
import { startKey } from '../planning/service.ts';
import { runService } from '../runs/service.ts';
import { scopeError, type Mandate } from './store.ts';

export function stepReady(ctx: AppContext, card: Card) {
  const { plans, settings } = ctx.repos;
  const step = plans.stepForCard(card.id);
  const rev = step && plans.revisions.get(step.revision_id);
  const plan = rev && plans.get(rev.plan_id);
  if (!step || !rev || !plan || plan.state !== 'started' || plan.current_revision !== rev.revision)
    return 'changed';
  if (
    settings.findByKey(startKey(card.project_id))?.value !== true ||
    settings.findByKey(pauseKey(plan.id))?.value
  )
    return 'paused';
  const graph = handoffGraph(ctx, card.project_id, rev.id);
  return graph.predecessors(step).some((prev) => {
    const order = prev.card_id ? ctx.repos.automation.byCard(prev.card_id) : null;
    if (order && order.intent.state !== 'done') return true;
    if (prev.card_id && card.kind === 'code') {
      const upstream = ctx.repos.cards.get(prev.card_id);
      if (upstream?.kind === 'code' && upstream.pr?.state !== 'merged') return true;
    }
    return !graph.current(prev);
  })
    ? 'dependency'
    : null;
}

export function stepAccepted(ctx: AppContext, c: Card, runId: string) {
  const step = ctx.repos.plans.stepForCard(c.id);
  if (!step) return false;
  const proof = handoffGraph(ctx, c.project_id, step.revision_id).current(step);
  return !!proof?.attempt_id && ctx.repos.plans.attempts.get(proof.attempt_id)?.run_id === runId;
}

// All eligibility, concurrency, cost and independent-review rules remain in
// dispatchPlan and run again when the specific runner claims the assignment.
export function dispatchStep(ctx: AppContext, c: Card, m: Mandate) {
  const step = ctx.repos.plans.stepForCard(c.id);
  const rev = step && ctx.repos.plans.revisions.get(step.revision_id);
  const project = ctx.repos.projects.get(c.project_id);
  if (!rev || !step || !project) throw scopeError();
  const hosts = ctx.repos.runners
    .list()
    .filter((h) => h.status === 'online' && h.capabilities.executors.includes(step.data.executor));
  let denied = planError('runner_unavailable', 'Kein passender Runner ist frei.');
  for (const h of hosts) {
    try {
      dispatchPlan(ctx, c, project, h, rev.revision);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      denied = e;
      continue;
    }
    return runService(ctx).enqueue(c.id, {
      actor: m.owner,
      mandate: true,
      planAssignment: { operation_id: m.id, revision: rev.revision, runner_id: h.id },
    });
  }
  throw denied;
}
