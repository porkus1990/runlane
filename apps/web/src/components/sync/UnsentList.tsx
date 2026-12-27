import { useTranslation } from 'react-i18next';
import type { SyncUnsent } from '../../sync/api.ts';
import { safeHttpUrl, unsentReason } from '../../sync/view.ts';
import { fieldLabel } from './fieldLabel.ts';

/** Local changes that did not reach the source, each with a plain sentence why. */
export function UnsentList({ unsent, source }: { unsent: SyncUnsent[]; source: string }) {
  const { t } = useTranslation('sync');
  const title = t('unsent.title', { source });
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-2 rounded-panel border border-border bg-surface p-4"
    >
      <h3 className="font-semibold">{title}</h3>
      <ul className="flex flex-col gap-2">
        {unsent.map((entry) => {
          const url = safeHttpUrl(entry.url);
          const reason = unsentReason(entry.reason);
          return (
            <li key={`${entry.field}-${entry.reason}`} className="text-sm">
              <strong>{fieldLabel(t, entry.field)}: </strong>
              {t(`unsent.reason.${reason}`)}
              {url && (
                <>
                  {' '}
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent underline"
                  >
                    {t(
                      reason === 'waiting_review' || reason === 'review_rejected'
                        ? 'unsent.openPullRequest'
                        : 'unsent.open',
                    )}
                    <span className="sr-only"> {t('card.newTab')}</span>
                  </a>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
