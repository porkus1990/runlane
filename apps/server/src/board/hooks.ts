/** Server-side subscriptions to board events, e.g. for column triggers (PLAN 7.1). */
import type { FastifyInstance } from 'fastify';
import type { Actor } from '@runlane/shared';
import type { ApiCard } from './common.ts';

export interface CardEntered {
  card: ApiCard;
  /** `null` for a new card. */
  from_column_id: string | null;
  to_column_id: string;
  actor: Actor;
  /** Part of a bulk change: nothing may start a run. */
  bulk?: boolean;
}

interface MovedData {
  card: ApiCard;
  from_column_id?: string;
  actor: Actor;
  reason?: string;
}

/**
 * Calls `handler` whenever a card enters a column: created there or moved from another one.
 * Moves caused by deleting a column do not count. The handler runs after the change is stored
 * and outside the request, its errors are only logged. Register it in an `onReady` hook or while
 * the module is loaded.
 */
export function onCardEntered(
  app: FastifyInstance,
  handler: (entered: CardEntered) => void | Promise<void>,
): () => void {
  return app.ctx.events.subscribe({
    close: () => {},
    send: (event) => {
      if (event.type !== 'card.created' && event.type !== 'card.moved') return;
      const { card, from_column_id = null, actor, reason } = event.data as MovedData;
      // A throw here would break the publisher, so incomplete events are skipped.
      if (!card || reason === 'column_deleted' || from_column_id === card.column_id) return;
      queueMicrotask(async () => {
        try {
          await handler({
            card,
            from_column_id,
            to_column_id: card.column_id,
            actor,
            bulk: reason === 'bulk',
          });
        } catch (error) {
          app.log.error({ err: error, card_id: card.id }, 'card hook failed');
        }
      });
    },
  });
}
