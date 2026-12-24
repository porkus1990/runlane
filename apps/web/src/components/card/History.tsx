import type { CardEvent } from '@runlane/shared';
import { useTranslation } from 'react-i18next';
import { actorName, formatTime } from './actor.ts';

export function History({ events }: { events: CardEvent[] }) {
  const { t } = useTranslation('card');
  return (
    <ul className="flex flex-col gap-1 text-sm text-muted">
      {events.map((event) => (
        <li key={event.id}>
          {formatTime(event.created_at)} · {actorName(t, event.actor)}:{' '}
          {t(`history.${event.type}`, {
            defaultValue: event.type,
            from: event.payload['from_column_name'],
            to: event.payload['to_column_name'],
            ref: event.payload['ref'],
            field: t(`history.field.${String(event.payload['field'])}`),
            winner: event.payload['winner'],
            name: event.payload['name'],
          })}
          {/* Both sides of a conflict are kept (PLAN 10.3). */}
          {event.type === 'issue_conflict' && (
            <details className="whitespace-pre-wrap break-words">
              <summary className="cursor-pointer">{t('history.bothVersions')}</summary>
              <p>Runlane: {String(event.payload['runlane'] ?? event.payload['werkbank'])}</p>
              <p>GitHub: {String(event.payload['github'])}</p>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}
