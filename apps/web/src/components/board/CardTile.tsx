import { useParams } from '@tanstack/react-router';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Glyph, KIND_ICONS } from '../Glyph.tsx';
import { Icon } from '../Icon.tsx';
import { QuickActions } from './QuickActions.tsx';
import { DueBadge } from './DueBadge.tsx';
import { useQuery } from '@tanstack/react-query';
import { workspaceQuery } from '../../board/workspace.ts';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BoardCard } from '../../board/types.ts';
import { WorkBadge } from '../home/Overview.tsx';
import { BoardRunStatus } from '../run/BoardRunStatus.tsx';
import { CardOriginTile } from '../sync/CardOrigin.tsx';
import { MergeButton } from '../card/MergeButton.tsx';
import { Assignee } from './Assignee.tsx';

const CHECK_STYLES = {
  none: 'text-muted',
  pending: 'text-warning',
  success: 'text-success',
  failure: 'text-danger',
  not_run: 'text-muted',
} as const;

/** The content of a card; also used as the copy that follows the pointer while dragging. */
export function CardFace({
  card,
  blocked,
  canManage = false,
  done = false,
}: {
  card: BoardCard;
  blocked: boolean;
  /** In a `done` column: the due date no longer counts. */
  done?: boolean;
  canManage?: boolean;
}) {
  const { t } = useTranslation('board');
  const work = useQuery({
    ...workspaceQuery,
    select: (rows) => rows.byId.get(card.id),
  }).data;
  return (
    <>
      <span className="flex flex-wrap items-center gap-x-2 pr-6 text-xs text-muted">
        <span
          className="card-kind"
          role="img"
          aria-label={t(`kind.${card.kind}`)}
          title={t(`kind.${card.kind}`)}
        >
          <Glyph name={KIND_ICONS[card.kind]} size={15} />
        </span>
        <span>{card.ref}</span>
        {card.priority !== 'mittel' && (
          <span className={card.priority === 'hoch' ? 'font-semibold text-danger' : ''}>
            {t(`priority.${card.priority}`)}
          </span>
        )}
        {card.assignee?.startsWith('agent:') && <span>{t('card.agent')}</span>}
        <Assignee card={card} />
        {card.schedule && (
          <span role="img" aria-label={t('card.scheduled')} title={t('card.scheduled')}>
            <Glyph name="Clock3" size={14} />
          </span>
        )}
        {card.due_at && <DueBadge dueAt={card.due_at} done={done} />}
        {blocked && <span className="text-warning">{t('card.blocked')}</span>}
        {card.pr && (
          <span className={CHECK_STYLES[card.pr.checks]}>
            {t('card.pr', { number: card.pr.number, checks: t(`checks.${card.pr.checks}`) })}
          </span>
        )}
      </span>
      <span
        className="line-clamp-3 text-[15px] font-semibold leading-snug [overflow-wrap:anywhere]"
        title={card.title}
      >
        {card.title}
      </span>
      {card.external_ref?.provider === 'sync' && (
        <CardOriginTile card={card} canManage={canManage} />
      )}
      {work?.intentReason ? (
        <WorkBadge card={work} />
      ) : work?.blocked ? (
        <span className="self-start ws-badge red">{t('workspace:unstarted')}</span>
      ) : (
        <BoardRunStatus projectId={card.project_id} cardId={card.id}>
          {work && <WorkBadge card={work} />}
        </BoardRunStatus>
      )}
      {card.labels.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {card.labels.map((label) => (
            <span key={label} className="rounded-full bg-surface-2 px-2 text-xs">
              {label}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

export const CARD_CLASS =
  'flex flex-col gap-2 rounded-control border border-border bg-surface p-3 text-left shadow-xs select-none';

export const CardTile = memo(function CardTile({
  canEdit,
  canManage = false,
  card,
  blocked,
  done,
  onOpen,
  checked = false,
  onToggle,
}: {
  card: BoardCard;
  blocked: boolean;
  done: boolean;
  checked?: boolean | undefined;
  /** Set while cards are selected: the tile is then a checkbox and cannot be dragged. */
  onToggle?: ((id: string) => void) | undefined;
  canEdit: boolean;
  canManage?: boolean;
  onOpen: (ref: string) => void;
}) {
  const { t } = useTranslation();
  const selected = useParams({ strict: false, select: (params) => params.card === card.ref });
  const [quick, setQuick] = useState(false);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    disabled: !canEdit || !!onToggle,
    id: card.id,
    data: { type: 'card' },
  });
  return (
    // Long lists stay fast: cards outside the view are not laid out.
    <li className="relative [contain-intrinsic-size:auto_5rem] [content-visibility:auto]">
      <div
        ref={setNodeRef}
        {...(onToggle
          ? { role: 'checkbox', tabIndex: 0, 'aria-checked': checked }
          : {
              'aria-haspopup': 'dialog' as const,
              'aria-current': selected || undefined,
              ...(canEdit ? attributes : { role: 'button', tabIndex: 0 }),
              ...listeners,
            })}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        className={`${CARD_CLASS} cursor-pointer hover:border-accent ${isDragging ? 'opacity-40' : ''} ${checked ? 'border-accent outline-2 -outline-offset-2 outline-accent' : ''}`}
        onClick={() => (onToggle ? onToggle(card.id) : onOpen(card.ref))}
        onKeyDown={(event) => {
          if (onToggle) {
            if (event.key !== ' ' && event.key !== 'Enter') return;
            event.preventDefault();
            onToggle(card.id);
            return;
          }
          // Space picks the card up (dnd-kit), Enter opens it.
          if ((event.key === 'Enter' || (!canEdit && event.key === ' ')) && !isDragging) {
            event.preventDefault();
            onOpen(card.ref);
          } else listeners?.['onKeyDown']?.(event);
        }}
      >
        <CardFace card={card} blocked={blocked} canManage={canManage} done={done} />
      </div>
      {onToggle && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute right-2 top-2 grid size-6 place-items-center rounded border-2 font-bold ${checked ? 'border-accent bg-accent text-accent-text' : 'border-muted bg-surface'}`}
        >
          {checked ? '✓' : ''}
        </span>
      )}
      {canEdit && !onToggle && (
        <button
          type="button"
          className="absolute right-0 top-0 grid size-10 place-items-center rounded-control text-muted hover:bg-surface-2"
          aria-label={card.ref + ' · ' + t('card:quick.title')}
          onClick={() => setQuick(true)}
        >
          <Icon name="more" />
        </button>
      )}
      {!onToggle && <MergeButton card={card} className="mt-1 w-full" />}
      {quick && (
        <QuickActions
          card={card}
          close={() => setQuick(false)}
          open={() => {
            setQuick(false);
            onOpen(card.ref);
          }}
        />
      )}
    </li>
  );
});
