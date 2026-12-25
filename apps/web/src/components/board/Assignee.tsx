/** The person a card is given to, as initials on the tile. */
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { assignedUser, peopleQuery } from '../../board/people.ts';
import type { BoardCard } from '../../board/types.ts';
import { initials } from '../Glyph.tsx';

export function Assignee({ card }: { card: BoardCard }) {
  const { t } = useTranslation('board');
  const user = assignedUser(card.assignee);
  const people = useQuery({ ...peopleQuery(card.project_id), enabled: !!user }).data?.people;
  if (!user || !people) return null;
  const name = people.find((p) => p.id === user)?.name;
  const label = name ? t('card.assignee', { name }) : t('card.noAccess');
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      // Not `rounded-full`: the board styles those as label pills.
      className="grid size-6 shrink-0 place-items-center whitespace-nowrap rounded-[50%] border border-border bg-surface-2 text-[10px] font-semibold text-text"
    >
      {name ? initials(name) : '?'}
    </span>
  );
}
