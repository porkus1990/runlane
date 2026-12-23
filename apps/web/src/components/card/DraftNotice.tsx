import { useTranslation } from 'react-i18next';

/** Shown while typed text is not stored yet, e.g. after a failed save or a reload. */
export function DraftNotice({ onSave, onDiscard }: { onSave: () => void; onDiscard: () => void }) {
  const { t } = useTranslation('card');
  return (
    <p className="draft-notice" role="status">
      <span>{t('draft.unsaved')}</span>
      {/* Keeps the field focused, so that leaving it does not save at the same time. */}
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onSave}>
        {t('draft.save')}
      </button>
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onDiscard}>
        {t('draft.discard')}
      </button>
    </p>
  );
}
