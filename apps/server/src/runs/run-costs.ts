/** The money side of one attempt: reservation, hand-over and booking. */
import { systemLog } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import type { RunJournal } from './journal.ts';
import { createRepositories } from '@runlane/db';
import { dispatchPlan } from '../planning/dispatch.ts';
import { isFinalStatus, type Project, type Run } from '@runlane/shared';
import { AppError } from '../errors.ts';
import type { RunFinishedMessage } from '../runners/dispatcher.ts';
import { runnerHub } from '../runners/hub.ts';
import {
  costBalance,
  costBlocked,
  costPreview,
  recordCost,
  reserveCost,
  updateAttemptCost,
} from './costs.ts';

export function issueCost(
  ctx: AppContext,
  run: Run,
  project: Project,
  hold: ReturnType<typeof reserveCost>,
  hasPlugins: boolean,
): boolean {
  return ctx.db.transaction(
    (tx) => {
      const repos = createRepositories(tx);
      const current = repos.projects.get(project.id);
      const card = repos.cards.get(run.card_id);
      if (
        !current ||
        current.archived ||
        !card ||
        card.archived ||
        card.project_id !== project.id ||
        repos.settings.getValue('automation_paused') ||
        costBlocked(repos, run.executor) ||
        Boolean(hold) !== Boolean(current.defaults.strict_budget)
      )
        return false;
      if (!hold)
        return (
          card.agent_config.max_cost_usd === undefined ||
          costPreview(repos, card, current, run.executor, run.model).reason !== 'insufficient'
        );
      const fresh = repos.costs.hold(run.id);
      if (hasPlugins || fresh?.state !== 'held') return false;
      const now = new Date();
      const runner = run.runner_id && repos.runners.get(run.runner_id);
      const planned = repos.plans.stepForCard(card.id);
      let costCard = card;
      if (planned) {
        if (!runner) return false;
        try {
          costCard = dispatchPlan(
            { ...ctx, repos },
            card,
            current,
            runner,
            undefined,
            run.id,
          ).costCard;
        } catch (error) {
          if (error instanceof AppError) return false;
          throw error;
        }
      }
      const quote = costPreview(repos, costCard, current, run.executor, run.model, undefined, now);
      if (
        quote.price_version_id !== fresh.price_version_id ||
        quote.ceiling_micros !== fresh.ceiling_micros ||
        quote.reason === 'blocked'
      )
        return false;
      for (const balance of [costBalance(repos, now), costBalance(repos, now, current)]) {
        if (
          balance.limit_micros !== null &&
          balance.charged_micros + balance.held_micros > balance.limit_micros
        )
          return false;
      }
      repos.costs.updateHold(fresh, { state: 'issued' });
      return true;
    },
    { behavior: 'immediate' },
  );
}

export function closeCost(ctx: AppContext, attempt: string) {
  ctx.db.transaction(
    (tx) => {
      const repos = createRepositories(tx);
      const hold = repos.costs.hold(attempt);
      if (hold?.state === 'held') recordCost(repos, hold, 'server:unsent', 'void', 0, new Date());
      else if (hold?.state === 'issued') repos.costs.updateHold(hold, { state: 'uncertain' });
    },
    { behavior: 'immediate' },
  );
}

export function bookFinishCost(
  ctx: AppContext,
  journal: RunJournal,
  run: Run,
  message: RunFinishedMessage,
): void {
  const knownTotal = message.usage?.cost_usd;
  if (
    (message.status === 'succeeded' || message.exit_reason === 'budget_exceeded') &&
    knownTotal !== undefined
  ) {
    applyCost(ctx, journal, run, 'runner:finished', 'final', knownTotal);
  } else {
    applyCost(ctx, journal, run, 'runner:finish-usage', 'usage', knownTotal);
    applyCost(ctx, journal, run, 'runner:finished', 'final', undefined);
  }
}

export function applyCost(
  ctx: AppContext,
  journal: RunJournal,
  run: Run,
  eventId: string,
  kind: 'usage' | 'final',
  usd: number | undefined,
) {
  const result = updateAttemptCost(ctx, run.id, eventId, kind, usd);
  if (!result) return;
  if (result.warning)
    journal.store(run, keyed(systemLog('warn', 'log.cost_warning'), 'costs.warning'));
  if (result.incident)
    journal.store(run, keyed(systemLog('error', 'log.cost_incident'), 'costs.incident'));
  if ((result.incident || result.exhausted) && !isFinalStatus(run.status))
    runnerHub(ctx).cancel(run.id);
}

/** The `message` of the cost events is a fixed key other readers look for; the code translates it. */
function keyed(event: ReturnType<typeof systemLog>, message: string) {
  return { ...event, payload: { ...event.payload, message } };
}
