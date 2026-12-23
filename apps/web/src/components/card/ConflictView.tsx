/** Both versions of a field somebody else changed meanwhile; the user picks or merges. */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../Button.tsx';
import type { Conflict } from './useCardSave.ts';

const MERGEABLE = ['title', 'body', 'acceptance'];

export function ConflictView({
  conflict,
  onResolve,
}: {
  conflict: Conflict;
  onResolve: (conflict: Conflict, value: unknown) => void;
}) {
  const { t } = useTranslation('card');
  const [merged, setMerged] = useState<string>();
  const { field, mine, theirs } = conflict;
  const name = t('conflict.fields.' + field, { defaultValue: field });
  const show = (value: unknown) => {
    if (value === null || value === '' || value === undefined) return t('conflict.empty');
    if (Array.isArray(value)) return value.join(', ');
    if (field === 'priority') return t('board:priority.' + String(value));
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  };
  return (
    <section className="conflict" role="alert" aria-label={t('conflict.title', { field: name })}>
      <h3>{t('conflict.title', { field: name })}</h3>
      <p>{t('conflict.hint')}</p>
      <div className="conflict-versions">
        <figure aria-label={t('conflict.mine')}>
          <figcaption>{t('conflict.mine')}</figcaption>
          <pre>{show(mine)}</pre>
        </figure>
        <figure aria-label={t('conflict.theirs')}>
          <figcaption>{t('conflict.theirs')}</figcaption>
          <pre>{show(theirs)}</pre>
        </figure>
      </div>
      {merged !== undefined && (
        <textarea
          aria-label={t('conflict.merged')}
          data-persisted
          rows={6}
          value={merged}
          onChange={(e) => setMerged(e.target.value)}
        />
      )}
      <div className="conflict-actions">
        {merged === undefined ? (
          <>
            <Button variant="secondary" onClick={() => onResolve(conflict, mine)}>
              {t('conflict.keepMine')}
            </Button>
            <Button variant="secondary" onClick={() => onResolve(conflict, theirs)}>
              {t('conflict.keepTheirs')}
            </Button>
            {MERGEABLE.includes(field) && (
              <Button
                variant="secondary"
                onClick={() =>
                  setMerged(
                    field === 'title' ? String(mine) : String(theirs) + '\n\n' + String(mine),
                  )
                }
              >
                {t('conflict.merge')}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button variant="primary" onClick={() => onResolve(conflict, merged)}>
              {t('conflict.saveMerged')}
            </Button>
            <Button variant="secondary" onClick={() => setMerged(undefined)}>
              {t('common:confirmation.cancel')}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
