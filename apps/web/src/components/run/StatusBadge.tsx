import type { RunStatus } from '@werkbank/shared';
import { useTranslation } from 'react-i18next';
import { isWorking, STATUS_STYLES } from '../../runs/format.ts';

export function StatusBadge({
  status,
  past = false,
}: {
  status: RunStatus;
  /** An entry of the log: what happened, so nothing spins. */
  past?: boolean;
}) {
  const { t } = useTranslation('runs');
  return (
    <span className={`inline-flex items-center gap-1.5 font-medium ${STATUS_STYLES[status]}`}>
      {!past && isWorking(status) && (
        <span
          aria-hidden
          className="size-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
        />
      )}
      {t(`status.${status}`)}
    </span>
  );
}
