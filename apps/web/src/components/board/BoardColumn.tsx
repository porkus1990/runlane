import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { Column } from '@werkbank/shared';
import { useTranslation } from 'react-i18next';
import type { BoardCard } from '../../board/types.ts';
import { Glyph } from '../Glyph.tsx';
import { Icon } from '../Icon.tsx';
import { CardTile } from './CardTile.tsx';
import { QuickAdd } from './QuickAdd.tsx';

const ICON_BUTTON =
  'size-11 shrink-0 cursor-pointer rounded-control text-lg text-muted hover:bg-surface-2';

export function BoardColumn({
  canManage,
  canEdit,
  slug,
  column,
  cards,
  total,
  isBlocked,
  adding,
  onAdd,
  onSettings,
  onExpand,
  onOpen,
}: {
  canManage: boolean;
  canEdit: boolean;
  slug: string;
  column: Column;
  /** Cards to show (after filtering). */
  cards: BoardCard[];
  /** All active cards of the column, for the counter and the WIP limit. */
  total: number;
  isBlocked: (card: BoardCard) => boolean;
  adding: boolean;
  onAdd: (columnId: string | null) => void;
  onSettings: (columnId: string) => void;
  onExpand: (columnId: string) => void;
  onOpen: (ref: string) => void;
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
        <span className={`text-sm ${over ? 'font-semibold text-danger' : 'text-muted'}`}>
          {column.wip_limit === null ? total : `${total}/${column.wip_limit}`}
        </span>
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
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto p-2 pt-0">
        <SortableContext items={cards.map((c) => c.id)} strategy={verticalListSortingStrategy}>
          <ul className="flex flex-col gap-2 empty:hidden">
            {cards.map((card) => (
              <CardTile
                canEdit={canEdit}
                key={card.id}
                card={card}
                blocked={isBlocked(card)}
                onOpen={onOpen}
              />
            ))}
          </ul>
        </SortableContext>
        {canEdit && !adding && (
          <button
            className="flex min-h-11 shrink-0 items-center gap-2 rounded-control px-2 text-sm font-medium text-muted hover:bg-surface"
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
