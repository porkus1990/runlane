/**
 * Sends a comment so that it is stored once, also when the answer of the server got lost: before
 * the same text goes out again, the card is asked whether it is already there. What was tried is
 * kept in `sessionStorage`, so that a second press or a reload checks as well.
 */
import type { QueryClient } from '@tanstack/react-query';
import type { CommentCreate } from '@runlane/shared';
import { api, ApiRequestError } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import { readDraft, removeDraft, writeDraft } from '../lib/draft-store.ts';
import type { CardDetail } from './types.ts';

type Comment = CardDetail['comments'][number];

const attemptKey = (ref: string) => 'sending:' + ref.toUpperCase();

/** Forgets the last attempt: a changed text is a new comment. */
export const forgetAttempt = (ref: string) => removeDraft(attemptKey(ref));

const known = (ids: string): string[] => {
  try {
    const value: unknown = JSON.parse(ids);
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

export async function sendComment(client: QueryClient, ref: string, input: CommentCreate) {
  const path = `/cards/${ref}/comments`;
  const attempt = readDraft(attemptKey(ref));
  if (attempt?.draft === input.body) {
    const { comments } = await api<{ comments: Comment[] }>(path);
    const before = new Set(known(attempt.base));
    const me = client.getQueryData(meQuery.queryKey)?.id;
    const arrived = comments.find(
      (c) =>
        !before.has(c.id) &&
        c.body === input.body &&
        (me ? c.author === 'user:' + me : c.author.startsWith('user:')),
    );
    if (arrived) {
      forgetAttempt(ref);
      return { comment: arrived };
    }
  } else {
    const detail = client.getQueryData<CardDetail>(['card', ref.toUpperCase()]);
    writeDraft(attemptKey(ref), {
      draft: input.body,
      base: JSON.stringify(detail?.comments.map((c) => c.id) ?? []),
    });
  }
  try {
    const sent = await api<{ comment: Comment }>(path, { method: 'POST', body: input });
    forgetAttempt(ref);
    return sent;
  } catch (error) {
    // A clear refusal stored nothing; without an answer it may have been stored.
    if (error instanceof ApiRequestError && error.status > 0 && error.status < 500)
      forgetAttempt(ref);
    throw error;
  }
}
