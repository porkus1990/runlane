import { useState } from 'react';
import { isPractice } from '../../lib/practice.ts';
import { readDraft, writeDraft } from '../../lib/draft-store.ts';
import {
  readUnsent,
  removeUnsent,
  sameText,
  writeUnsent,
  type Unsent,
} from '../../lib/unsent-comment.ts';

/**
 * The submitted, unconfirmed comment of this account on a card. Call it before the draft is read:
 * in a new tab it puts the text back into the field.
 */
export function useUnsentComment(userId: string | undefined, cardId: string, draftKey: string) {
  const owner = isPractice ? undefined : userId;
  const read = () => {
    const unsent = owner ? readUnsent(owner, cardId) : null;
    if (unsent && !readDraft(draftKey)) writeDraft(draftKey, { draft: unsent.body, base: '' });
    return { key: draftKey, unsent };
  };
  const [state, setState] = useState(read);
  if (state.key !== draftKey) setState(read());
  const held = state.unsent;
  const set = (unsent: Unsent | null) => setState({ key: draftKey, unsent });
  return {
    held,
    /** Keeps the text before it leaves, with what the card showed when it was first submitted. */
    keep(body: string, comments: string[]): string[] {
      const before = [owner ? readUnsent(owner, cardId) : null, held].find(
        (unsent) => unsent && sameText(unsent.body, body),
      );
      const unsent = before ?? { body, known: comments, at: Date.now() };
      if (owner) writeUnsent(owner, cardId, unsent);
      set(unsent);
      return unsent.known;
    },
    drop(body: string) {
      if (owner) removeUnsent(owner, cardId, body);
      setState((now) =>
        now.unsent && sameText(now.unsent.body, body) ? { ...now, unsent: null } : now,
      );
    },
  };
}
