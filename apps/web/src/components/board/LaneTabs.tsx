/** On a phone the four states are tabs with one lane below; a ticket can be dropped on a tab. */
import { useDroppable } from '@dnd-kit/core';
import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { lanes, type Lane } from '../../board/lanes.ts';
import './lane-tabs.css';

/** The width at which the lanes no longer fit side by side (`styles/reference.css`). */
const PHONE = '(max-width: 620px)';

export const usePhone = () =>
  useSyncExternalStore(
    (listener) => {
      const query = window.matchMedia(PHONE);
      query.addEventListener('change', listener);
      return () => query.removeEventListener('change', listener);
    },
    () => window.matchMedia(PHONE).matches,
    () => false,
  );

const PREFIX = 'tab:';

/** The lane a drop target stands for, be it the lane itself or its tab. */
export const droppedLane = (id: string | number) => String(id).replace(PREFIX, '') as Lane;

export function LaneTabs({
  active,
  counts,
  onSelect,
}: {
  active: Lane;
  counts: Record<Lane, number>;
  onSelect: (lane: Lane) => void;
}) {
  const { t } = useTranslation('workspace');
  return (
    <div className="lane-tabs" role="group" aria-label={t('board')}>
      {lanes.map((name) => (
        <Tab
          key={name}
          name={name}
          count={counts[name]}
          selected={name === active}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

function Tab({
  name,
  count,
  selected,
  onSelect,
}: {
  name: Lane;
  count: number;
  selected: boolean;
  onSelect: (lane: Lane) => void;
}) {
  const { t } = useTranslation('workspace');
  const { setNodeRef, isOver } = useDroppable({ id: PREFIX + name });
  return (
    <button
      ref={setNodeRef}
      type="button"
      className={isOver ? 'lane-over' : undefined}
      aria-pressed={selected}
      onClick={() => onSelect(name)}
    >
      <span>{t(name)}</span> <em>{count}</em>
    </button>
  );
}
