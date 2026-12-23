/** A failed refresh above data that is already shown; the data stays usable. */
import { useTranslation } from 'react-i18next';
import { Recovery } from './Recovery.tsx';

export function StaleBanner({ error, readAgain }: { error: unknown; readAgain: () => void }) {
  const { t } = useTranslation('recovery');
  return (
    <div className="stale-banner">
      <p>{t('stale')}</p>
      <Recovery error={error} readAgain={readAgain} />
    </div>
  );
}
