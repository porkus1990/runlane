import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { SYNC_ERROR_REASONS, staleSyncQuery } from '../../sync/stale.ts';
import { formatDateTime } from '../../i18n/format.ts';
import { Glyph } from '../Glyph.tsx';

/** Owner notice: a scheduled sync that stopped succeeding. Gone after the next success. */
export function StaleSync() {
  const { t } = useTranslation('sync');
  const stale = useQuery(staleSyncQuery).data?.stale;
  if (!stale?.length) return null;
  return (
    <section className="panel stale-sync" aria-labelledby="stale-sync-title">
      <h2 id="stale-sync-title">
        <Glyph name="TriangleAlert" size={17} />
        {t('stale.title')}
      </h2>
      <ul>
        {stale.map((entry) => (
          <li key={entry.source_id}>
            <div>
              <strong>{entry.name}</strong>
              <p>
                {entry.last_success_at
                  ? t('stale.lastSuccess', { date: formatDateTime(entry.last_success_at) })
                  : t('stale.neverSucceeded')}{' '}
                {t(
                  'stale.reason.' +
                    (SYNC_ERROR_REASONS.includes(entry.reason) ? entry.reason : 'other'),
                )}
              </p>
            </div>
            <Link className="quiet" to="/settings" hash="settings-sync-sources">
              {t('stale.open')}
              <Glyph name="ArrowRight" size={15} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
