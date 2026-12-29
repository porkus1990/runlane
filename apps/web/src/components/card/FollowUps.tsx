/** Where the work goes on when an agent split a task into cards. */
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { ApiCard, BoardData, CardLink } from '../../board/types.ts';
import { useMoveCard } from '../../board/api.ts';
import { errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';

export const openLinks = (cards: readonly CardLink[] = []) =>
  cards.filter((c) => !c.done && !c.archived);

export function FollowUps({
  card,
  board,
  cards,
  readOnly,
}: {
  card: ApiCard;
  board: BoardData;
  cards: readonly CardLink[];
  readOnly: boolean;
}) {
  const { t } = useTranslation('runs');
  const move = useMoveCard(board.project.slug);
  if (cards.length === 0) return null;
  const open = openLinks(cards).length;
  const waiting = board.columns.find(
    (c) => c.role === 'waiting' && c.trigger?.on_enter !== 'start_run',
  );
  const done = board.columns.find((c) => c.id === card.column_id)?.role === 'done';
  const column = (id: string) => board.columns.find((c) => c.id === id)?.name ?? '';
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold">{t('followUps.title')}</h3>
      <p className={open && done ? 'text-warning' : 'text-sm text-muted'}>
        {t(open ? (done ? 'followUps.tooEarly' : 'followUps.open') : 'followUps.done')}
      </p>
      <ul className="flex flex-col gap-2">
        {cards.map((c) => (
          <li key={c.id}>
            <Link
              className="flex min-h-11 flex-wrap items-center gap-x-3 rounded-control border border-border px-3 py-2 hover:bg-surface-2"
              to={'/projects/' + board.project.slug + '/' + c.ref}
            >
              <span className="font-medium">{c.ref}</span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{c.title}</span>
              <span className={c.done ? 'text-sm text-success' : 'text-sm text-warning'}>
                {column(c.column_id)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {open > 0 && done && waiting && !readOnly && (
        <Button
          variant="secondary"
          className="self-start"
          disabled={move.isPending}
          onClick={() =>
            move.mutate({
              card,
              target: { column_id: waiting.id, before_id: null, after_id: null },
            })
          }
        >
          {t('followUps.reopen')}
        </Button>
      )}
      {move.error && (
        <p role="alert" className="text-danger">
          {errorText(t, move.error)}
        </p>
      )}
    </div>
  );
}
