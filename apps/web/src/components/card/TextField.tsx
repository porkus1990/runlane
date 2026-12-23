import type { InputHTMLAttributes } from 'react';
import { useDraft, type SaveDraft } from '../../board/draft.ts';
import { DraftNotice } from './DraftNotice.tsx';
import { Field } from '../Field.tsx';

/** A `Field` that saves when it is left or with Enter. */
export function TextField({
  value,
  onSave,
  draftKey,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  label: string;
  hint?: string;
  value: string;
  onSave: SaveDraft;
  draftKey?: string | undefined;
}) {
  const draft = useDraft(value, onSave, draftKey);
  return (
    <>
      <Field
        {...props}
        value={draft.value}
        onChange={(e) => draft.set(e.target.value)}
        onBlur={() => {
          // A required field that was emptied goes back to the stored value.
          if (props.required && !draft.value.trim()) draft.reset();
          else draft.commit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') draft.commit();
        }}
        data-persisted={draftKey ? true : undefined}
      />
      {draft.unsaved && draftKey && <DraftNotice onSave={draft.commit} onDiscard={draft.discard} />}
    </>
  );
}
