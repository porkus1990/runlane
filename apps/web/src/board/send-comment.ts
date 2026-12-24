/**
 * Sends a comment so that it is stored once, also when the answer of the server got lost or
 * another tab sends the same unsent text: first the card is asked whether it is already there.
 * Where the browser has locks, two tabs do that one after the other.
 */
import type { CommentCreate } from '@runlane/shared';
import { api } from '../lib/api.ts';
import { isPractice } from '../lib/practice.ts';
import { arrivedIn } from '../lib/unsent-comment.ts';
import type { CardDetail } from './types.ts';

export type Comment = CardDetail['comments'][number];

export interface OutgoingComment extends CommentCreate {
  cardId: string;
  /** Comments the card had when this text was first submitted. */
  known: string[];
}

export async function sendComment(
  ref: string,
  userId: string | undefined,
  { cardId, known, ...input }: OutgoingComment,
): Promise<{ comment: Comment }> {
  const path = `/cards/${ref}/comments`;
  const send = async () => {
    // The practice workspace lives in this tab only; nothing can get lost there.
    if (!isPractice) {
      const { comments } = await api<{ comments: Comment[] }>(path);
      const arrived = arrivedIn(comments, { body: input.body, known }, userId);
      if (arrived) return { comment: arrived };
    }
    return api<{ comment: Comment }>(path, { method: 'POST', body: input });
  };
  // Locks exist only on HTTPS and localhost.
  return navigator.locks ? navigator.locks.request('runlane:comment:' + cardId, send) : send();
}
