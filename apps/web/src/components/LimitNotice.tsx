import { useTranslation } from 'react-i18next';

/** Tells the user that a list was cut at a limit instead of cutting it silently. */
export function LimitNotice({ count, show }: { count: number; show: boolean }) {
  const { t } = useTranslation('common');
  if (!show) return null;
  return (
    <p role="status" className="text-sm text-muted">
      {t('limit.newest', { count })}
    </p>
  );
}
