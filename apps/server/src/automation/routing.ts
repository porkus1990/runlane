import type { Card, Project } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { runnerMatches, chooseRunModel } from '../runs/capacity.ts';
import { modelFits } from '../runs/model-auto.ts';
import { ACTIVE_STATUSES } from '../runs/common.ts';
import { isParked } from '../runs/state.ts';
import { getPolicy } from './store.ts';

// Ranking happens once, before the first run. A quote for equal units is only
// used to compare known prices. Unknown rates are never interpreted as free.
export function routeCode(
  ctx: AppContext,
  card: Card,
  project: Project,
  preferred: string,
  prompt: string,
) {
  const p = getPolicy(ctx, project.id);
  const m = ctx.repos.automation.byCard(card.id);
  if (
    !p.dual_cli ||
    preferred !== (p.executor ?? project.defaults.executor) ||
    m?.origin !== 'user' ||
    card.agent_config.executor ||
    card.kind !== 'code' ||
    card.agent_config.profile === 'reviewer' ||
    m.intent.run_id ||
    !['codex-cli', 'claude-code'].includes(preferred)
  )
    return preferred;
  const alternate = preferred === 'claude-code' ? 'codex-cli' : 'claude-code';
  const active = ctx.repos.runs.listByStatus(ACTIVE_STATUSES).filter((r) => !isParked(ctx, r));
  const waiting = ctx.repos.runs.listByStatus(['queued']);
  const runners = ctx.repos.runners.list().filter((h) => h.status === 'online');
  const limits = project.defaults.limits;
  const ranked = [preferred, alternate].flatMap((executor) => {
    if (limits?.allowed_executors && !limits.allowed_executors.includes(executor)) return [];
    const { selection, cost } = chooseRunModel(ctx, card, project, executor, 'auto', prompt, {
      input_units: 1000,
      output_units: 1000,
      tool_units: 0,
    });
    if (
      selection.blocked ||
      selection.independent_review ||
      (limits?.allowed_models &&
        (!selection.model || !limits.allowed_models.includes(selection.model)))
    )
      return [];
    const hosts = runners.filter(
      (h) =>
        runnerMatches(ctx, h, { executor }, card, project) &&
        modelFits(ctx, card, project, executor, selection.model, h, Buffer.byteLength(prompt)),
    );
    const free = hosts.reduce(
      (total, h) =>
        total +
        Math.max(0, h.limits.max_parallel - active.filter((r) => r.runner_id === h.id).length),
      0,
    );
    if (!free) return [];
    const queued = waiting.filter(
      (r) => r.executor === executor && ctx.repos.cards.get(r.card_id)?.project_id === project.id,
    ).length;
    return [{ executor, load: queued / free, price: cost.estimate_micros }];
  });
  ranked.sort((left, right) => {
    if (left.price !== null && right.price !== null && left.price !== right.price)
      return left.price - right.price;
    if (left.price !== null && right.price === null) return -1;
    if (left.price === null && right.price !== null) return 1;
    return left.load - right.load;
  });
  // No eligible alternate means keeping the requested primary in the usual queue.
  return ranked[0]?.executor ?? preferred;
}
