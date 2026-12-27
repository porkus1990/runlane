import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../i18n/format.ts';
import { errorText } from '../../lib/api.ts';
import { linkRunsQuery, type SyncRun } from '../../sync/api.ts';
import { errorKey, runCounts, runSeconds } from '../../sync/view.ts';

function RunRow({ run, hints }: { run: SyncRun; hints: boolean }) {
  const { t } = useTranslation('sync');
  const counts = runCounts(run);
  const seconds = runSeconds(run);
  return (
    <li className="flex flex-col gap-0.5 border-t border-border py-1.5 first:border-t-0">
      <span className="flex flex-wrap items-baseline gap-x-2">
        <strong>{t(`runs.kind.${run.kind}`)}</strong>
        <span>{t(`runs.status.${run.status}`)}</span>
        <time dateTime={run.started_at} className="text-muted">
          {formatDateTime(run.started_at)}
        </time>
        {seconds !== null && <span className="text-muted">{t('runs.duration', { seconds })}</span>}
      </span>
      {run.kind !== 'discover' && (
        <span className="text-muted">
          {t(hints ? 'runs.countsHints' : 'runs.counts', {
            created: counts.created,
            updated: counts.updated,
            archived: counts.archived,
            conflicts: counts.conflicts,
            pushed: counts.pushed,
          })}
        </span>
      )}
      {run.error_code && (
        <span className="text-danger">{t(`runs.error.${errorKey(run.error_code)}`)}</span>
      )}
    </li>
  );
}

/** The last runs of a link as a small list (updates through the live events, see `useSyncLive`). */
export function RunList({
  project,
  link,
  hints,
}: {
  project: string;
  link: string;
  hints: boolean;
}) {
  const { t } = useTranslation('sync');
  const runs = useQuery(linkRunsQuery(project, link));
  return (
    <section aria-label={t('runs.title')} className="flex flex-col gap-1 text-sm">
      <h5 className="font-semibold">{t('runs.title')}</h5>
      {runs.error && (
        <p role="alert" className="text-danger">
          {errorText(t, runs.error)}
        </p>
      )}
      {runs.data && runs.data.length === 0 && <p className="text-muted">{t('runs.none')}</p>}
      {runs.data && runs.data.length > 0 && (
        <ul aria-label={t('runs.title')}>
          {runs.data.map((run) => (
            <RunRow key={run.id} run={run} hints={hints} />
          ))}
        </ul>
      )}
    </section>
  );
}
