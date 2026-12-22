import { useDraft } from '../../board/draft.ts';
import { useUpdateCard } from '../../board/api.ts';
import { useTranslation } from 'react-i18next';
import { Recovery } from '../Recovery.tsx';
import { Glyph } from '../Glyph.tsx';
export function TaskTitle({ title, cardRef }: { title: string; cardRef: string }) {
  const { t } = useTranslation('card');
  const update = useUpdateCard(cardRef);
  const draft = useDraft(title, (value) => {
    const next = value.trim();
    if (next && next !== title) update.mutate({ title: next });
  });
  return (
    <div className="editor task-title">
      <textarea
        aria-label={t('title')}
        value={draft.value}
        rows={1}
        maxLength={300}
        required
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
      {update.error && <Recovery error={update.error} />}
    </div>
  );
}
