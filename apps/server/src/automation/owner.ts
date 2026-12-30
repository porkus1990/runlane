/**
 * What the owner did with a card, and what the automation counts from there: every counter of
 * automatic attempts starts again with the owner, and no card gets more than a fixed number of
 * automatic runs in between.
 */
import type { Actor, Card, CardEvent, Run } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import { ANSWERED, DECIDED } from '../runs/common.ts';
import { getPolicy, isOwner, standing, type Mandate } from './store.ts';

/** Card event: the owner continued, answered, decided or moved the card. */
export const OWNER_ACTED = 'automation.owner';
/** Automatic runs of one card between two actions of the owner; waits for a limit do not count. */
export const MAX_AUTOMATIC_RUNS = 10;

/**
 * The orders that run by themselves: the standing order of a project for its cards and their
 * parts. Plan steps, series, releases and orders for a single card keep their own rules.
 */
export const owned = (m: Mandate, p: AutomationPolicy) =>
  standing(p) &&
  p.goal !== 'release' &&
  (m.origin === 'user' || m.origin === 'part') &&
  !m.intent.series;

export function ownedCard(ctx: AppContext, card: Card): Mandate | null {
  const m = ctx.repos.automation.byCard(card.id);
  return m && owned(m, getPolicy(ctx, card.project_id)) ? m : null;
}

export function noteOwner(ctx: AppContext, cardId: string, actor: Actor, action: string) {
  if (!ctx.repos.automation.byCard(cardId) || !isOwner(ctx, actor)) return;
  ctx.repos.cardEvents.create({
    card_id: cardId,
    actor,
    type: OWNER_ACTED,
    payload: { action },
  });
}

function lastOwnerAction(ctx: AppContext, events: CardEvent[]) {
  return events.findLastIndex(
    (e) =>
      (e.type === OWNER_ACTED ||
        e.type === 'automation.commissioned' ||
        (e.type === 'run_queued' && e.payload.person === true)) &&
      isOwner(ctx, e.actor),
  );
}

/**
 * Since when failures are counted: the owner's last action, or the last run that succeeded. An
 * answered question or decided approval is no step of the task.
 */
export function zeroPoint(ctx: AppContext, cardId: string): string {
  const events = ctx.repos.cardEvents.listByCard(cardId);
  const acted = events[lastOwnerAction(ctx, events)]?.created_at ?? '';
  const success = ctx.repos.runs
    .listByCard(cardId)
    .findLast(
      (r) => r.status === 'succeeded' && r.exit_reason !== ANSWERED && r.exit_reason !== DECIDED,
    );
  const done = success?.finished_at ?? '';
  return done > acted ? done : acted;
}

/** Whether the card has used up the automatic runs it gets without the owner. */
export function runsUsedUp(ctx: AppContext, cardId: string, parent: Run | null): boolean {
  if (parent?.exit_reason === 'usage_limit') return false;
  const events = ctx.repos.cardEvents.listByCard(cardId);
  const automatic = events.slice(lastOwnerAction(ctx, events) + 1).filter((e) => {
    if (e.type !== 'run_queued' || e.payload.person === true) return false;
    const run = ctx.repos.runs.get(String(e.payload.run_id));
    const before = run?.parent_run_id ? ctx.repos.runs.get(run.parent_run_id) : undefined;
    return before?.exit_reason !== 'usage_limit';
  });
  return automatic.length >= MAX_AUTOMATIC_RUNS;
}
