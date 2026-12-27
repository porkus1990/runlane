import { useTranslation } from 'react-i18next';

/** Value text is shown as plain text only (never as markup), long lines wrap. */
export function ValueBox({
  label,
  value,
  note,
}: {
  label: string;
  value: string | null;
  note?: string;
}) {
  const { t } = useTranslation('sync');
  return (
    <div className="min-w-0 flex-1">
      <h6 className="text-xs font-semibold text-muted">{label}</h6>
      {value === null ? (
        <p className="text-sm text-warning">{note}</p>
      ) : (
        <pre
          tabIndex={0}
          aria-label={label}
          className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-control bg-surface-2 p-2 text-sm"
        >
          {value === '' ? t('conflicts.empty') : value}
        </pre>
      )}
    </div>
  );
}
