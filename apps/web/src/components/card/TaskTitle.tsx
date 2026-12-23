import type { CardUpdate } from '@runlane/shared';
import { useDraft } from '../../board/draft.ts';
import { DraftNotice } from './DraftNotice.tsx';
import { useUpdateCard } from '../../board/api.ts';
import { useTranslation } from 'react-i18next';
import { Recovery } from '../Recovery.tsx';
import { Glyph } from '../Glyph.tsx';
export function TaskTitle({
  title,
  cardRef,
  save,
}: {
  title: string;
  cardRef: string;
  save?: (patch: CardUpdate, base: CardUpdate) => Promise<unknown>;
}) {
  const { t } = useTranslation('card');
  const update = useUpdateCard(cardRef);
  const draft = useDraft(
    title,
    (value, base) => {
      const next = value.trim();
      if (!next || next === title) return;
      if (save) return save({ title: next }, { title: base });
      return update.mutateAsync({ title: next });
    },
    cardRef + ':title',
  );
  return (
    <div className="editor task-title">
      <textarea
        aria-label={t('title')}
        value={draft.value}
        rows={1}
        maxLength={300}
        required
        data-persisted
        onChange={(event) => draft.set(event.target.value.replace(/[\r\n]+/g, ' '))}
        onBlur={() => {
          if (!draft.value.trim()) draft.reset();
          else draft.commit();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      <button
        type="button"
        className="tk-icon"
        aria-label={t('drawer.title')}
        title={t('drawer.title')}
        onClick={(e) => e.currentTarget.parentElement?.querySelector('textarea')?.focus()}
      >
        <Glyph name="Pencil" size={15} />
      </button>
      {draft.unsaved && <DraftNotice onSave={draft.commit} onDiscard={draft.discard} />}
      {update.error && <Recovery error={update.error} />}
    </div>
  );
}
