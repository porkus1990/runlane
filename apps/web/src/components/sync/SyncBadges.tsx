import { useTranslation } from 'react-i18next';

/** Counts at the project: hints and unsent changes are calm, conflicts of the older rules are a warning. */
export function SyncBadges({
  hints,
  conflicts,
  unsent,
}: {
  hints: number;
  conflicts: number;
  unsent: number;
}) {
  const { t } = useTranslation('sync');
  const calm = 'rounded-full border border-border px-2 text-xs text-muted';
  return (
    <>
      {hints > 0 && <span className={calm}>{t('project.openHints', { count: hints })}</span>}
      {unsent > 0 && <span className={calm}>{t('project.unsent', { count: unsent })}</span>}
      {conflicts > 0 && (
        <span className="rounded-full border border-warning px-2 text-xs text-warning">
          {t('project.openConflicts', { count: conflicts })}
        </span>
      )}
    </>
  );
}
