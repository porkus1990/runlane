/** Saves fields of a card together with what the change is based on, and collects conflicts. */
import { useState } from 'react';
import type { CardUpdate } from '@runlane/shared';
import { useUpdateCard } from '../../board/api.ts';
import type { ApiCard } from '../../board/types.ts';
import { ApiRequestError } from '../../lib/api.ts';
import { resetDraft } from '../../lib/draft-store.ts';
import { toLocalInput } from './values.ts';

export type Field = keyof CardUpdate;

export interface Conflict {
  field: Field;
  mine: unknown;
  theirs: unknown;
}

/** The text a field shows for a value, and the key its unsaved text is kept under. */
export function draftOf(card: ApiCard, field: Field, value: unknown): [string, string] | null {
  const text = typeof value === 'string' ? value : '';
  if (field === 'title') return [card.ref + ':title', text];
  if (field === 'body' || field === 'acceptance') return [card.id + ':' + field, text];
  if (field === 'due_at') return [card.id + ':due', text ? toLocalInput(text) : ''];
  if (field === 'labels')
    return [card.id + ':labels', Array.isArray(value) ? value.join(', ') : ''];
  return null;
}

export function useCardSave(card: ApiCard) {
  const update = useUpdateCard(card.ref);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);

  const without = (fields: string[]) =>
    setConflicts((open) => open.filter((c) => !fields.includes(c.field)));

  const save = (patch: CardUpdate, base?: CardUpdate) => {
    const read = Object.fromEntries(
      Object.keys(patch).map((key) => [key, card[key as keyof ApiCard]]),
    );
    const saved = update.mutateAsync({
      ...patch,
      expected: { updated_at: card.updated_at, ...read, ...base },
    });
    saved.then(
      () => without(Object.keys(patch)),
      (error: unknown) => {
        if (!(error instanceof ApiRequestError) || error.code !== 'board.card_changed') return;
        const { fields, card: current } = error.details as { fields: Field[]; card: ApiCard };
        setConflicts((open) => [
          ...open.filter((c) => !fields.includes(c.field)),
          ...fields.map((field) => ({
            field,
            mine: patch[field],
            theirs: current[field as keyof ApiCard],
          })),
        ]);
      },
    );
    return saved;
  };

  /** `value` is what should be stored now; the current state itself needs no write. */
  const resolve = (conflict: Conflict, value: unknown) => {
    without([conflict.field]);
    const draft = draftOf(card, conflict.field, value);
    if (draft) resetDraft(...draft);
    if (value === conflict.theirs) return;
    // A failure lands in the conflict view or in `error` again.
    save(
      { [conflict.field]: value } as CardUpdate,
      {
        [conflict.field]: conflict.theirs,
      } as CardUpdate,
    ).catch(() => undefined);
  };

  return { save, error: update.error, conflicts, resolve };
}
