import { useConfirmedComplete } from '../../automation/state/confirmComplete.ts';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
} from '@dnd-kit/core';
import { arrayMove, horizontalListSortingStrategy, SortableContext } from '@dnd-kit/sortable';
import { useCallback, useEffect, useMemo, useState, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useColumnChange, useMoveCard } from '../../board/api.ts';
import { BULK_LIMIT } from '../../board/bulk.ts';
import { isFiltering, matches, NO_FILTERS, type Filters } from '../../board/filters.ts';
import { neighbours } from '../../board/move.ts';
import type { BoardCard, BoardData } from '../../board/types.ts';
import { errorText } from '../../lib/api.ts';
import { Dialog } from '../Dialog.tsx';
import { Icon } from '../Icon.tsx';
import { AutomationLine } from '../../automation/AutomationLine.tsx';
import { FilterBar } from './FilterBar.tsx';
import { BulkBar } from './BulkBar.tsx';
import { useSelection } from './useSelection.ts';
import { Glyph } from '../Glyph.tsx';
import { BoardColumn } from './BoardColumn.tsx';
import { Button } from '../Button.tsx';
import { ArchiveList } from './ArchiveList.tsx';
import { CARD_CLASS, CardFace } from './CardTile.tsx';
import { ColumnDialog } from './ColumnDialog.tsx';
import { collision, keyboardCoordinates } from './dnd.ts';
import { useProjectPermissions } from '../../lib/permissions.ts';

/** Card ids per column. */
type Lists = Record<string, string[]>;

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable]');

export function Board({
  slug,
  board,
  filters,
  onOpen,
  project,
  options,
  labels,
  onChange,
  children,
  searching = false,
}: {
  slug: string;
  project: ReactNode;
  options: ReactNode;
  labels: string[];
  onChange: (filters: Filters) => void;
  children: ReactNode;
  /** The server search for the text filter has not answered yet. */
  searching?: boolean;
  board: BoardData;
  filters: Filters;
  onOpen: (ref: string) => void;
}) {
  const { t } = useTranslation('board');
  const { edit: canEdit, manage: canManage } = useProjectPermissions(slug);
  const moveCard = useMoveCard(slug, useConfirmedComplete());
  const changeColumn = useColumnChange(slug);
  const [dragged, setDragged] = useState<{ id: string; lists: Lists } | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [settings, setSettings] = useState<string | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [newColumn, setNewColumn] = useState(false);

  const columns = filters.role
    ? board.columns.filter((c) => c.role === filters.role)
    : board.columns;
  const strip = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState('');
  const index = Math.max(
    0,
    columns.findIndex((c) => c.id === current),
  );
  const active = columns[index];
  const jump = (position: number) => {
    const column = columns[position];
    if (!column) return;
    strip.current
      ?.querySelectorAll('[data-column-id]')
      [position]?.scrollIntoView({ block: 'nearest', inline: 'center' });
    setCurrent(column.id);
  };
  const syncPosition = () => {
    const row = strip.current;
    if (!row || row.scrollWidth <= row.clientWidth) return;
    const center = row.getBoundingClientRect().left + row.clientWidth / 2;
    let nearest = Infinity;
    let id = '';
    for (const node of row.querySelectorAll<HTMLElement>('[data-column-id]')) {
      const rect = node.getBoundingClientRect();
      const distance = Math.abs(rect.left + rect.width / 2 - center);
      if (distance < nearest) {
        nearest = distance;
        id = node.dataset['columnId']!;
      }
    }
    setCurrent(id);
  };
  const first = columns.find((c) => !c.collapsed);
  const target = active && !active.collapsed ? active : first;
  const byId = useMemo(() => new Map(board.cards.map((c) => [c.id, c])), [board.cards]);
  const visible = useMemo(() => {
    const lists: Lists = Object.fromEntries(board.columns.map((c) => [c.id, []]));
    for (const card of board.cards) {
      if (matches(card, filters)) lists[card.column_id]?.push(card.id);
    }
    return lists;
  }, [board.columns, board.cards, filters]);
  const lists = dragged?.lists ?? visible;
  const selection = useSelection();
  const selecting = selection.active && canEdit && !filters.archived;
  // Only what is on the board counts: not filtered away and not in a folded column.
  const shown = selecting
    ? columns.filter((c) => !(canManage && c.collapsed)).flatMap((c) => visible[c.id] ?? [])
    : [];
  const chosen = shown.filter((id) => selection.ids.has(id)).flatMap((id) => byId.get(id) ?? []);

  /** A card waits while one of its dependencies is not in a `done` column. */
  const isBlocked = useCallback(
    (card: BoardCard) =>
      card.depends_on.some((id) => {
        const other = byId.get(id);
        const column = board.columns.find((c) => c.id === other?.column_id);
        return column !== undefined && column.role !== 'done';
      }),
    [byId, board.columns],
  );

  // `n` adds a card to the focused column, else to the first one.
  useEffect(() => {
    // New cards would be invisible while the archive is shown.
    if (!canEdit || filters.archived) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'n' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (typing(event.target) || document.querySelector('dialog[open]')) return;
      const focused = (event.target as HTMLElement).closest<HTMLElement>('[data-column-id]');
      const open = columns.filter((c) => !c.collapsed);
      const target = open.find((c) => c.id === focused?.dataset['columnId']) ?? open[0];
      if (!target) return;
      event.preventDefault();
      setAdding(target.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [columns, canEdit, filters.archived]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // A short press first, so that swiping still scrolls the board.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: keyboardCoordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );

  const nameOf = (id: string | number) =>
    byId.get(String(id))?.ref ?? board.columns.find((c) => c.id === id)?.name ?? '';
  const columnOf = (current: Lists, id: string) =>
    current[id] ? id : Object.keys(current).find((key) => current[key]!.includes(id));

  const announcements: Announcements = {
    onDragStart: ({ active }) => t('dnd.start', { item: nameOf(active.id) }),
    onDragOver: ({ active, over }) =>
      over ? t('dnd.over', { item: nameOf(active.id), target: nameOf(over.id) }) : undefined,
    onDragEnd: ({ active }) => t('dnd.end', { item: nameOf(active.id) }),
    onDragCancel: ({ active }) => t('dnd.cancel', { item: nameOf(active.id) }),
  };

  /** While dragging, a card changes into the list it hovers over. */
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over || active.data.current?.['type'] !== 'card') return;
    setDragged((state) => {
      if (!state) return state;
      const id = String(active.id);
      const from = columnOf(state.lists, id);
      const to = columnOf(state.lists, String(over.id));
      if (!from || !to || from === to) return state;
      const target = state.lists[to]!;
      const at = target.indexOf(String(over.id));
      const below =
        active.rect.current.translated &&
        active.rect.current.translated.top > over.rect.top + over.rect.height / 2;
      const index = at < 0 ? target.length : at + (below ? 1 : 0);
      return {
        id: state.id,
        lists: {
          ...state.lists,
          [from]: state.lists[from]!.filter((c) => c !== id),
          [to]: target.toSpliced(index, 0, id),
        },
      };
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const state = dragged;
    setDragged(null);
    if (!over) return;
    const id = String(active.id);

    if (active.data.current?.['type'] === 'column') {
      const order = board.columns.map((c) => c.id);
      const next = arrayMove(order, order.indexOf(id), order.indexOf(String(over.id)));
      if (next.join() !== order.join()) {
        changeColumn.mutate({ type: 'move', id, ...neighbours(next, id) });
      }
      return;
    }

    const card = byId.get(id);
    const column_id = state && columnOf(state.lists, id);
    if (!state || !card || !column_id) return;
    let list = state.lists[column_id]!;
    const overIndex = list.indexOf(String(over.id));
    if (overIndex >= 0) list = arrayMove(list, list.indexOf(id), overIndex);
    if (column_id === card.column_id && list.join() === visible[column_id]!.join()) return;
    moveCard.mutate({ card, target: { column_id, ...neighbours(list, id) } });
  };

  const error = moveCard.error ?? changeColumn.error;
  const filtering = isFiltering(filters);
  const found = columns.reduce((sum, c) => sum + (visible[c.id]?.length ?? 0), 0);
  const nothing = filtering && !searching && found === 0 && board.cards.length > 0;
  const draggedCard = dragged && byId.get(dragged.id);
  const selected = board.columns.find((c) => c.id === settings);

  return (
    <>
      <FilterBar
        project={project}
        filters={filters}
        labels={labels}
        onChange={onChange}
        actions={
          <>
            {canEdit && !filters.archived && (
              <button
                className="tool"
                aria-label={t('bulk.select')}
                aria-pressed={selecting}
                onClick={selection.toggleMode}
              >
                <Glyph name="ListChecks" size={16} />
                <span className="hidden sm:inline">{t('bulk.select')}</span>
              </button>
            )}
            {canEdit && (
              <button
                className="tool brand"
                aria-label={t('create')}
                disabled={!first || filters.archived}
                onClick={() => {
                  const column = window.matchMedia('(max-width: 639px)').matches ? target : first;
                  if (column) setAdding(column.id);
                }}
              >
                <Icon name="plus" />
                <span className="hidden sm:inline">{t('create')}</span>
              </button>
            )}
            {canManage && (
              <>
                <div className="hidden xl:flex ml-auto max-w-full flex-wrap items-center gap-1">
                  {options}
                  <button className="tool" onClick={() => setNewColumn(true)}>
                    {t('column.new')}
                  </button>
                </div>
                <button
                  aria-label={t('options')}
                  className="grid size-11 shrink-0 place-items-center xl:hidden"
                  onClick={() => setShowOptions(true)}
                >
                  <Icon name="more" />
                </button>
                {showOptions && (
                  <Dialog title={t('options')} onClose={() => setShowOptions(false)}>
                    {options}
                    <button
                      className="tool"
                      onClick={() => {
                        setShowOptions(false);
                        setNewColumn(true);
                      }}
                    >
                      {t('column.new')}
                    </button>
                  </Dialog>
                )}
              </>
            )}
          </>
        }
      />
      <AutomationLine board={board} />
      {children}
      {filters.archived && (
        <ArchiveList slug={slug} filters={filters} canEdit={canEdit} onOpen={onOpen} />
      )}
      {!filters.archived && nothing && (
        <div role="status" className="flex flex-wrap items-center gap-3 px-4 md:px-6">
          <span>{t('filter.noMatch')}</span>
          <Button variant="ghost" onClick={() => onChange(NO_FILTERS)}>
            {t('filter.resetAll')}
          </Button>
        </div>
      )}
      {!filters.archived && active && (
        <div className="mx-4 flex items-center rounded-control border border-border bg-surface sm:hidden">
          <button
            className="grid size-11 shrink-0 place-items-center disabled:opacity-30"
            disabled={!index}
            aria-label={t('previous')}
            onClick={() => jump(index - 1)}
          >
            <Icon name="left" />
          </button>
          <select
            aria-label={t('choose')}
            className="h-11 min-w-0 flex-1 truncate font-semibold"
            value={active.id}
            onChange={(e) => jump(e.target.selectedIndex)}
          >
            {columns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {lists[c.id]?.length}
                {filtering && ' / ' + board.cards.filter((card) => card.column_id === c.id).length}
              </option>
            ))}
          </select>
          <span className="px-2 text-xs text-muted">
            {t('position', { index: index + 1, count: columns.length })}
          </span>
          <button
            className="grid size-11 shrink-0 place-items-center disabled:opacity-30"
            disabled={index === columns.length - 1}
            aria-label={t('next')}
            onClick={() => jump(index + 1)}
          >
            <Icon name="right" />
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="px-4 text-danger">
          {errorText(t, error)}
        </p>
      )}
      {!filters.archived && (
        <DndContext
          sensors={sensors}
          collisionDetection={collision}
          accessibility={{
            announcements,
            screenReaderInstructions: { draggable: t('dnd.instructions') },
          }}
          onDragStart={({ active }) => setDragged({ id: String(active.id), lists: visible })}
          onDragOver={onDragOver}
          onDragEnd={onDragEnd}
          onDragCancel={() => setDragged(null)}
        >
          <div
            ref={strip}
            onScroll={syncPosition}
            data-testid="board-columns"
            className={`flex min-h-0 flex-1 items-start gap-3 overflow-x-auto px-4 md:px-6 pb-4 ${
              // Snapping would fight the automatic scrolling of a drag.
              dragged ? '' : 'snap-x snap-mandatory sm:snap-none'
            }`}
          >
            <SortableContext
              items={columns.map((c) => c.id)}
              strategy={horizontalListSortingStrategy}
            >
              {columns.map((column) => (
                <BoardColumn
                  canManage={canManage}
                  canEdit={canEdit}
                  key={column.id}
                  slug={slug}
                  column={column}
                  cards={(lists[column.id] ?? []).flatMap((id) => byId.get(id) ?? [])}
                  total={board.cards.filter((c) => c.column_id === column.id).length}
                  matched={filtering ? (lists[column.id]?.length ?? 0) : undefined}
                  isBlocked={isBlocked}
                  adding={adding === column.id}
                  onAdd={setAdding}
                  onSettings={setSettings}
                  onExpand={(id) =>
                    changeColumn.mutate({ type: 'update', id, patch: { collapsed: false } })
                  }
                  onOpen={onOpen}
                  draggedId={dragged?.id ?? null}
                  selected={selecting ? selection.ids : undefined}
                  onToggle={selecting ? selection.toggle : undefined}
                />
              ))}
            </SortableContext>
          </div>
          <DragOverlay>
            {draggedCard && (
              <div className={`${CARD_CLASS} rotate-2 cursor-grabbing shadow-lg`}>
                <CardFace
                  card={draggedCard}
                  blocked={isBlocked(draggedCard)}
                  done={filters.doneColumns?.has(draggedCard.column_id)}
                />
              </div>
            )}
          </DragOverlay>
        </DndContext>
      )}
      {selecting && (
        <BulkBar
          slug={slug}
          columns={board.columns}
          chosen={chosen}
          hidden={[...selection.ids].filter((id) => byId.has(id)).length - chosen.length}
          selectable={shown.length}
          onSelectAll={() => selection.set(shown.slice(0, BULK_LIMIT))}
          onClear={selection.clear}
          onClose={selection.toggleMode}
        />
      )}
      {(selected || newColumn) && (
        <ColumnDialog
          slug={slug}
          columns={board.columns}
          column={selected ?? null}
          cardCount={board.cards.filter((c) => c.column_id === selected?.id).length}
          onClose={() => {
            setSettings(null);
            setNewColumn(false);
          }}
        />
      )}
    </>
  );
}
