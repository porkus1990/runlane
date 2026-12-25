import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { Column } from '@runlane/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BoardCard } from '../../board/types.ts';
import { Glyph } from '../Glyph.tsx';
import { Icon } from '../Icon.tsx';
import { CardTile } from './CardTile.tsx';
import { QuickAdd } from './QuickAdd.tsx';
import { WINDOW_STEP, WINDOW_THRESHOLD, remaining, shownCount, windowCards } from './window.ts';

const ICON_BUTTON =
  'size-11 shrink-0 cursor-pointer rounded-control text-lg text-muted hover:bg-surface-2';

export function BoardColumn({
  canManage,
  canEdit,
  slug,
  column,
  cards,
  total,
  matched,
  isBlocked,
  adding,
  onAdd,
  onSettings,
  onExpand,
  onOpen,
  draggedId = null,
  selected,
  onToggle,
}: {
  canManage: boolean;
  canEdit: boolean;
  slug: string;
  column: Column;
  /** Cards to show (after filtering). */
  cards: BoardCard[];
  /** All active cards of the column, for the counter and the WIP limit. */
  total: number;
  /** Number of cards that pass the filters; `undefined` while nothing is filtered. */
  matched?: number | undefined;
  isBlocked: (card: BoardCard) => boolean;
  adding: boolean;
  onAdd: (columnId: string | null) => void;
  onSettings: (columnId: string) => void;
  onExpand: (columnId: string) => void;
  onOpen: (ref: string) => void;
  /** Card being dragged, kept rendered even behind the window. */
  draggedId?: string | null;
  /** While cards are selected for a bulk change; `onToggle` is set then. */
  selected?: ReadonlySet<string> | undefined;
  onToggle?: ((id: string) => void) | undefined;
}) {
  const { t } = useTranslation('board');
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    disabled: { draggable: !canManage, droppable: false },
    id: column.id,
    data: { type: 'column' },
  });
  const [requested, setRequested] = useState(WINDOW_STEP);
  const status = useRef<HTMLParagraphElement>(null);
  const focusStatus = useRef(false);
  const rendered = windowCards(cards, requested, draggedId, selected);
  const { hidden, next } = remaining(cards.length, requested);
  useEffect(() => {
    // The button disappears after the last batch; keep the keyboard focus on the page.
    if (focusStatus.current && hidden === 0) status.current?.focus();
    focusStatus.current = false;
  }, [hidden]);
  const style = { transform: CSS.Translate.toString(transform), transition };
  const over = column.wip_limit !== null && total > column.wip_limit;

  if (canManage && column.collapsed) {
    return (
      <section
        ref={setNodeRef}
        style={style}
        aria-label={column.name}
        data-column-id={column.id}
        className="flex shrink-0 snap-center flex-col items-center gap-2 rounded-panel bg-surface-2 p-1"
      >
        <button
          type="button"
          className={ICON_BUTTON}
          aria-label={t('column.expand', { name: column.name })}
          onClick={() => onExpand(column.id)}
        >
          ↔
        </button>
        <span className="text-sm font-semibold [writing-mode:vertical-rl]">
          {column.name} · {total}
        </span>
      </section>
    );
  }

  return (
    <section
      ref={setNodeRef}
      style={style}
      aria-label={column.name}
      data-column-id={column.id}
      data-role={column.role}
      className={`lane flex max-h-full w-full shrink-0 snap-center flex-col rounded-panel bg-surface-2 sm:min-w-[13.5rem] xl:min-w-[11.5rem] sm:max-w-80 sm:flex-1 ${
        isDragging ? 'opacity-50' : ''
      }`}
    >
      <header className="flex items-center gap-1 p-1">
        {canManage && (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            className="group grid h-11 w-8 sm:w-6 shrink-0 place-items-center touch-none cursor-grab"
            aria-label={t('column.drag', { name: column.name })}
          >
            <span className="lane-dot size-2.5 rounded-full group-hover:hidden" />
            <span className="hidden group-hover:inline">⠿</span>
          </button>
        )}
        <h2 title={column.name} className="min-w-0 text-sm font-semibold">
          {column.name}
        </h2>
        {matched === undefined && (
          <span className={`text-sm ${over ? 'font-semibold text-danger' : 'text-muted'}`}>
            {column.wip_limit === null ? total : `${total}/${column.wip_limit}`}
          </span>
        )}
        {column.trigger?.on_enter === 'start_run' && (
          <span role="img" aria-label={t('column.starts')} title={t('column.starts')}>
            <Glyph name="Zap" size={15} />
          </span>
        )}
        {canManage && (
          <button
            type="button"
            className={`${ICON_BUTTON} ml-auto grid place-items-center sm:w-8`}
            aria-label={t('column.settings', { name: column.name })}
            onClick={() => onSettings(column.id)}
          >
            <Icon name="more" />
          </button>
        )}
      </header>
      {/* On its own line: next to the name it would break narrow columns. */}
      {matched !== undefined && (
        <p className="-mt-1 px-3 pb-2 text-xs text-muted">
          {t('column.matched', { shown: matched, total })}
        </p>
      )}
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-2 pt-0">
        <SortableContext items={rendered.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          <ul className="flex flex-col gap-2 empty:hidden">
            {rendered.map((card) => (
              <CardTile
                canEdit={canEdit}
                canManage={canManage}
                key={card.id}
                card={card}
                blocked={isBlocked(card)}
                done={column.role === 'done'}
                onOpen={onOpen}
                checked={onToggle && selected?.has(card.id)}
                onToggle={onToggle}
              />
            ))}
          </ul>
        </SortableContext>
        {hidden > 0 ? (
          <button
            type="button"
            className="min-h-11 shrink-0 cursor-pointer rounded-control px-2 text-sm font-medium text-accent hover:bg-surface"
            onClick={() => {
              focusStatus.current = hidden <= next;
              setRequested(shownCount(cards.length, requested) + WINDOW_STEP);
            }}
          >
            {t('column.more', { count: next, hidden })}
          </button>
        ) : null}
        {cards.length > WINDOW_THRESHOLD ? (
          <p
            ref={status}
            tabIndex={-1}
            role="status"
            aria-live="polite"
            className="px-2 text-xs text-muted"
          >
            {t('column.shown', { shown: rendered.length, total: cards.length })}
          </p>
        ) : null}
        {canEdit && !adding && (
          <button
            className="column-add"
            aria-label={t('column.add', { name: column.name })}
            onClick={() => onAdd(column.id)}
          >
            <Icon name="plus" />
            {t('addCard')}
          </button>
        )}
        {adding && <QuickAdd slug={slug} columnId={column.id} onClose={() => onAdd(null)} />}
      </div>
    </section>
  );
}
