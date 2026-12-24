/** Lane and ticket of the board across projects. */
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { boardQuery } from '../../board/api.ts';
import type { Lane } from '../../board/lanes.ts';
import type { WorkCard } from '../../board/workspace.ts';
import type { ProjectSummary } from '../../board/types.ts';
import { isPractice } from '../../lib/practice.ts';
import { ProjectGlyph } from '../Glyph.tsx';
import { Badge, WorkBadge } from '../home/Overview.tsx';
import { Icon } from '../Icon.tsx';
import { QuickActions } from './QuickActions.tsx';

const COLORS = { open: 'gray', running: 'blue', attention: 'amber', done: 'green' } as const;

export function OverviewLane({
  name,
  count,
  titled = true,
  children,
}: {
  name: Lane;
  count: number;
  /** Without the heading where the tabs above already name the lane. */
  titled?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation('workspace');
  const { setNodeRef, isOver } = useDroppable({ id: name });
  return (
    <section
      ref={setNodeRef}
      className={'lane' + (isOver ? ' lane-over' : '')}
      aria-label={t(name)}
      data-lane={name}
    >
      {titled && (
        <h3>
          <Badge text={t(name)} color={COLORS[name]} />
          <em>{count}</em>
        </h3>
      )}
      {children}
    </section>
  );
}

export function OverviewTicket({
  card,
  project,
  index,
  selected,
  search,
  onOpen,
}: {
  card: WorkCard;
  project: ProjectSummary;
  index: number;
  selected: boolean;
  search: Record<string, string>;
  onOpen: (ref: string) => void;
}) {
  const { t } = useTranslation('card');
  const [quick, setQuick] = useState(false);
  const canEdit = !isPractice && project.permissions?.edit === true;
  const { setNodeRef, listeners, transform, isDragging } = useDraggable({
    id: card.id,
    disabled: !canEdit,
  });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      className={'ticket-item' + (isDragging ? ' dragging' : '')}
      style={{ transform: CSS.Translate.toString(transform) }}
    >
      <Link
        className="panel ticket"
        draggable={false}
        data-selected={selected || undefined}
        aria-haspopup={isPractice ? undefined : 'dialog'}
        resetScroll={isPractice}
        state={isPractice ? { fromWorkspace: '/board' } : { boardOverlay: true }}
        to={isPractice ? '/tasks/' + project.slug + '/' + card.ref : '/board'}
        search={isPractice ? {} : search}
      >
        <div className="flex">
          <ProjectGlyph index={index} small />
          <em>{card.ref}</em>
        </div>
        <h3 className="line-clamp-3 [overflow-wrap:anywhere]" title={card.title}>
          {card.title}
        </h3>
        <WorkBadge card={card} />
      </Link>
      {canEdit && (
        <button
          type="button"
          className="ticket-more"
          aria-label={card.ref + ' · ' + t('quick.title')}
          onClick={() => setQuick(true)}
        >
          <Icon name="more" />
        </button>
      )}
      {quick && (
        <Quick
          slug={project.slug}
          cardId={card.id}
          close={() => setQuick(false)}
          open={() => {
            setQuick(false);
            onOpen(card.ref);
          }}
        />
      )}
    </div>
  );
}

/** The actions of a tile on a project board, also reachable by keyboard and touch here. */
function Quick({
  slug,
  cardId,
  close,
  open,
}: {
  slug: string;
  cardId: string;
  close: () => void;
  open: () => void;
}) {
  const card = useQuery(boardQuery(slug)).data?.cards.find((c) => c.id === cardId);
  return card ? <QuickActions card={card} close={close} open={open} /> : null;
}
