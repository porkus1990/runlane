/**
 * Which cards need a decision ("needs you") and which merely wait. A card that only sits in a
 * column with the role `waiting` or `blocked` (e.g. after an import) asks for nothing and goes to
 * the separate waiting list.
 */
import { attention, isCapacityWait, type WorkCard } from '@runlane/shared/workspace';
import type { CardState } from '@runlane/shared/work-state';

export type InboxEntry = WorkCard & { bucket: 'action' | 'waiting' | null };

export function classify(card: WorkCard): InboxEntry {
  const action = (attention_kind: WorkCard['attention_kind'], decision: WorkCard['decision']) => ({
    ...card,
    attention_kind: attention_kind!,
    decision,
    bucket: 'action' as const,
  });
  const waiting = {
    ...card,
    attention_kind: 'waiting' as const,
    decision: null,
    bucket: 'waiting' as const,
  };
  const kind = attention(card);
  if (kind === 'gmailDelivery') return action('delivery', 'confirm_delivery');
  if (card.state) return byState(card, card.state, action, waiting);
  switch (kind) {
    case 'question':
      return action('question', 'answer');
    case 'approval':
      return action('approval', 'decide');
    case 'failed':
      return action('failed', 'retry');
    case 'unstarted':
      return action('start', 'complete');
    case 'review':
      return action('review', 'review');
    case 'waiting':
      // A start held back by budget, pause or a missing runner needs the owner; a busy one not.
      return card.status === 'queued' && card.queueReason && !isCapacityWait(card.queueReason)
        ? action('start', 'unblock')
        : waiting;
    case 'blocked':
      return waiting;
    default:
      return { ...card, bucket: null };
  }
}

/** The one state of the card decides; the kinds only keep older clients informed. */
function byState(
  card: WorkCard,
  state: CardState,
  action: (kind: WorkCard['attention_kind'], decision: WorkCard['decision']) => InboxEntry,
  waiting: InboxEntry,
): InboxEntry {
  switch (state.id) {
    case 'ask':
      return state.code === 'question'
        ? action('question', 'answer')
        : action('approval', 'decide');
    case 'merge':
      return action('review', 'review');
    case 'you':
      return card.status === 'failed' || card.status === 'timed_out'
        ? action('failed', 'retry')
        : action('start', 'complete');
    case 'run':
    case 'done':
      return { ...card, bucket: null };
    default:
      return waiting;
  }
}

/** The entry as sent to the client, without the internal bucket. */
export function toCard({ bucket: _bucket, ...card }: InboxEntry): WorkCard {
  return card;
}
