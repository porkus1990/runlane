/** Why the last attempt did not get going, and when the next one follows. */
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../i18n/format.ts';
import type { CardRunsData } from '../../runs/api.ts';
import { useSystemText } from '../system-text.tsx';

export function StartProblem({ data }: { data: CardRunsData }) {
  const { t } = useTranslation('runs');
  const translate = useSystemText();
  const failure = data.last_failure;
  const latest = data.runs.at(-1);
  if (!failure || !latest) return null;
  const reason =
    translate(failure)?.text ??
    failure.message ??
    t('reason.' + failure.exit_reason, { defaultValue: failure.exit_reason });
  const next = latest.status === 'queued' && latest.not_before;
  let text: string;
  if (next && Date.parse(next) > Date.now()) {
    text = t('failure.retry', {
      attempt: failure.attempt,
      reason,
      time: formatDateTime(next, { timeStyle: 'short' }),
    });
  } else if (latest.status === 'failed' && failure.exit_reason === 'repo_path_missing') {
    text = t('failure.notStarted', { reason });
  } else return null;
  return (
    <p role="status" className="mb-3 rounded-panel bg-[var(--attention)] p-3 text-sm break-words">
      {text}
    </p>
  );
}
