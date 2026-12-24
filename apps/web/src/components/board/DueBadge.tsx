import { useTranslation } from 'react-i18next';
import { dueState } from '../../board/due.ts';
import { useToday } from '../../board/today.ts';
import { activeLanguage } from '../../i18n/index.ts';
import { formatDateTime } from '../../i18n/format.ts';
import { Glyph } from '../Glyph.tsx';

/** The due date of a card. Overdue says so in words and with another symbol, not only in red. */
export function DueBadge({ dueAt, done }: { dueAt: string; done: boolean }) {
  const { t } = useTranslation('board');
  const today = useToday();
  const state = done ? 'later' : dueState(dueAt, today);
  const date = formatDateTime(dueAt, {
    day: 'numeric',
    month: activeLanguage() === 'en' ? 'short' : 'numeric',
    ...(new Date(dueAt).getFullYear() === Number(today.slice(0, 4)) ? {} : { year: 'numeric' }),
  });
  return (
    <span
      className={
        'inline-flex items-center gap-1 ' +
        (state === 'overdue' ? 'font-semibold text-danger' : 'text-muted')
      }
    >
      <Glyph name={state === 'overdue' ? 'CircleAlert' : 'Clock3'} size={13} />
      {t(state === 'overdue' ? 'due.overdue' : 'due.on', { date })}
    </span>
  );
}
