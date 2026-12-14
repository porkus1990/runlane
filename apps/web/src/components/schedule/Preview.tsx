import { formatDateTime } from '../../i18n/format.ts';
import { useTranslation } from 'react-i18next';
import type { SchedulePreview } from './api.ts';

/** Meaning of a schedule: wording, cron expression and the next dates in its time zone. */
export function Preview({ preview }: { preview: SchedulePreview }) {
  const { t, i18n } = useTranslation('card');
  const { schedule, description, next } = preview;
  const cron = 'cron' in schedule ? schedule : null;
  const format = (iso: string) =>
    formatDateTime(iso, {
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(cron ? { timeZone: cron.tz } : {}),
    });

  return (
    <div className="flex flex-col gap-1 text-sm">
      {cron && (
        <>
          <p className="font-medium">
            {(i18n.resolvedLanguage === 'de' ? description : null) ?? cron.cron}
          </p>
          <p className="text-muted">
            <code>{cron.cron}</code> · {cron.tz}
            {cron.until && ` · ${t('schedule.ends', { date: format(cron.until) })}`}
          </p>
        </>
      )}
      {next.length > 0 ? (
        <>
          <p className="text-muted">{t(cron ? 'schedule.next' : 'schedule.on')}</p>
          <ul>
            {next.map((date) => (
              <li key={date}>{format(date)}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-muted">{t('schedule.over')}</p>
      )}
    </div>
  );
}
