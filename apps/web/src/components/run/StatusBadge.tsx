import type { RunStatus } from '@runlane/shared';
import { useTranslation } from 'react-i18next';
import { isWorking, runLook } from '../../runs/format.ts';

export function StatusBadge({
  status,
  reason,
  past = false,
}: {
  status: RunStatus;
  /** `exit_reason` of the run: tells unfinished work from a failure. */
  reason?: string | null | undefined;
  /** An entry of the log: what happened, so nothing spins. */
  past?: boolean;
}) {
  const { t } = useTranslation('runs');
  const look = runLook({ status, exit_reason: reason ?? null });
  return (
    <span className={`inline-flex items-center gap-1.5 font-medium ${look.style}`}>
      {!past && isWorking(status) && (
        <span
          aria-hidden
          className="size-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
        />
      )}
      {t(`status.${look.name}`)}
    </span>
  );
}
