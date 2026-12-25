/**
 * Who gets a push message about a card. Asked when a message is queued and again before every
 * attempt: an account that lost its access, was locked or removed receives nothing, waiting
 * messages included.
 */
import type { DeliveryEventKind } from '@runlane/db';
import type { Card } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { isActiveAccount, readPrefs } from './prefs.ts';
import type { NotifyEvent } from './settings.ts';

export const EVENT_OF_KIND: Record<DeliveryEventKind, NotifyEvent> = {
  approval: 'waiting',
  expiring: 'waiting',
  question: 'waiting',
  done: 'done',
  failed: 'failed',
  alert: 'failed',
};

const userOf = (actor: string | null | undefined): string | undefined =>
  actor?.startsWith('user:') ? actor.slice('user:'.length) : undefined;

/** The person who started the run, or the run it continues when the server queued it itself. */
function startedBy(ctx: AppContext, cardId: string, runId: string | null): string | undefined {
  const queued = ctx.repos.cardEvents.listByCard(cardId).filter((e) => e.type === 'run_queued');
  const seen = new Set<string>();
  let id = runId;
  while (id && !seen.has(id)) {
    seen.add(id);
    const starter = userOf(queued.find((e) => e.payload.run_id === id)?.actor);
    if (starter) return starter;
    id = ctx.repos.runs.get(id)?.parent_run_id ?? null;
  }
  return undefined;
}

/** The assigned person as long as they have access, otherwise whoever started the run. */
function responsible(ctx: AppContext, card: Card, runId: string | null): string | undefined {
  const assigned = userOf(card.assignee);
  if (assigned && ctx.repos.access.hasProjectAccess(assigned, card.project_id)) return assigned;
  return startedBy(ctx, card.id, runId);
}

function wantsCard(
  ctx: AppContext,
  userId: string,
  event: NotifyEvent,
  card: Card,
  mine: () => string | undefined,
): boolean {
  if (!ctx.repos.access.hasProjectAccess(userId, card.project_id)) return false;
  const { scope, events } = readPrefs(ctx, userId);
  if (scope === 'off' || !events[event]) return false;
  return scope === 'all' || mine() === userId;
}

/** Operator alerts concern the instance, not a card: owners only. */
function wantsAlert(ctx: AppContext, userId: string): boolean {
  if (ctx.repos.users.get(userId)?.role !== 'owner' || !isActiveAccount(ctx, userId)) return false;
  const { scope, events } = readPrefs(ctx, userId);
  return scope !== 'off' && events.failed;
}

export interface Target {
  kind: DeliveryEventKind;
  card_id?: string | null | undefined;
  run_id?: string | null | undefined;
}

/** Whether this account should receive this message now. */
export function mayReceive(ctx: AppContext, userId: string, target: Target): boolean {
  if (target.kind === 'alert') return wantsAlert(ctx, userId);
  const card = target.card_id ? ctx.repos.cards.get(target.card_id) : undefined;
  if (!card) return false;
  return wantsCard(ctx, userId, EVENT_OF_KIND[target.kind], card, () =>
    responsible(ctx, card, target.run_id ?? null),
  );
}

/** The accounts with a device that should receive this message. */
export function pushRecipients(ctx: AppContext, target: Target): string[] {
  return ctx.repos.pushDevices.userIds().filter((id) => mayReceive(ctx, id, target));
}
