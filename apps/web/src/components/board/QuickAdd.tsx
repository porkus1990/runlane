import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCreateCard } from '../../board/api.ts';
import { errorText } from '../../lib/api.ts';

/** Title-only input at the end of a column; stays open so that several cards can be noted. */
export function QuickAdd({
  slug,
  columnId,
  onClose,
}: {
  slug: string;
  columnId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('board');
  const create = useCreateCard(slug);
  const [title, setTitle] = useState('');

  const submit = () => {
    const value = title.trim();
    if (!value) return;
    setTitle('');
    // The text comes back if saving fails.
    create.mutate({ column_id: columnId, title: value }, { onError: () => setTitle(value) });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="flex flex-col gap-1"
    >
      <textarea
        autoFocus
        aria-label={t('quickAdd.label')}
        placeholder={t('quickAdd.placeholder')}
        rows={2}
        maxLength={300}
        value={title}
        ref={(node) => node?.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
        }}
        onBlur={() => {
          if (!title.trim()) onClose();
        }}
        className="w-full rounded-control border border-accent bg-surface p-3 text-sm"
      />
      {create.error && (
        <p role="alert" className="text-sm text-danger">
          {errorText(t, create.error)}
        </p>
      )}
    </form>
  );
}
