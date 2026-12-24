/**
 * A submitted comment the server has not confirmed yet. Unlike the other drafts it lies in
 * `localStorage`, so that it survives a closed tab: per account and card, with the comments the
 * card had then (to tell later whether it arrived). Removed on confirmation, clear refusal,
 * emptied field and sign-out, and after seven days.
 */
export interface Unsent {
  body: string;
  known: string[];
  at: number;
}

const PREFIX = 'runlane:unsent:';
export const UNSENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const keyOf = (userId: string, cardId: string) => PREFIX + userId + ':' + cardId;

export const sameText = (a: string, b: string) => a.trim() === b.trim();

/** Did the text arrive as a comment of this account that the card did not have before? */
export const arrivedIn = <T extends { id: string; body: string; author: string }>(
  comments: readonly T[],
  unsent: Pick<Unsent, 'body' | 'known'>,
  userId: string | undefined,
): T | undefined =>
  comments.find(
    (c) =>
      !unsent.known.includes(c.id) &&
      sameText(c.body, unsent.body) &&
      (userId ? c.author === 'user:' + userId : c.author.startsWith('user:')),
  );

const parse = (raw: string | null): Unsent | null => {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<Unsent> | null;
    return value && typeof value.body === 'string' && typeof value.at === 'number'
      ? {
          body: value.body,
          known: Array.isArray(value.known) ? value.known : [],
          at: value.at,
        }
      : null;
  } catch {
    return null;
  }
};

export function readUnsent(userId: string, cardId: string, now = Date.now()): Unsent | null {
  try {
    const key = keyOf(userId, cardId);
    const unsent = parse(localStorage.getItem(key));
    if (unsent && now - unsent.at <= UNSENT_MAX_AGE_MS) return unsent;
    localStorage.removeItem(key);
  } catch {
    // Blocked storage: the text still lives in the tab.
  }
  return null;
}

export function writeUnsent(userId: string, cardId: string, unsent: Unsent): void {
  try {
    localStorage.setItem(keyOf(userId, cardId), JSON.stringify(unsent));
  } catch {
    // Full or blocked storage: see above.
  }
}

/** Only the entry of this text: another tab may meanwhile have stored a different one. */
export function removeUnsent(userId: string, cardId: string, body: string): void {
  const unsent = readUnsent(userId, cardId);
  if (unsent && sameText(unsent.body, body)) localStorage.removeItem(keyOf(userId, cardId));
}

/** Expired entries of cards nobody opens again must not stay; `0` removes all of them. */
export function clearUnsent(maxAge = 0, now = Date.now()): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX)) continue;
      const unsent = parse(localStorage.getItem(key));
      if (!maxAge || !unsent || now - unsent.at > maxAge) localStorage.removeItem(key);
    }
  } catch {
    // Blocked storage holds nothing.
  }
}
