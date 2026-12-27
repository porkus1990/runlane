import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Project } from '@runlane/shared';
import type { ApiCard } from '../../board/types.ts';
import type { SyncConflict } from '../../sync/api.ts';
import { groupConflicts } from '../../sync/view.ts';
import { Button } from '../Button.tsx';
import { fieldLabel } from './fieldLabel.ts';
import { ResultNotice } from './ResultNotice.tsx';
import { SyncHints } from './SyncHints.tsx';

/**
 * Open hints of a project grouped by card. The values are read only for a card that is opened here, so a long
 * list asks the source nothing.
 */
export function HintList({
  project,
  cards,
  hints,
}: {
  project: Project;
  cards: Pick<ApiCard, 'id' | 'ref' | 'title'>[];
  hints: SyncConflict[];
}) {
  const { t } = useTranslation('sync');
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const groups = groupConflicts(hints);
  return (
    <section aria-label={t('hints.list')} className="flex flex-col gap-2">
      <h4 className="font-semibold">{t('hints.list')}</h4>
      <ResultNotice message={notice} />
      {groups.length === 0 && <p className="text-sm text-muted">{t('hints.none')}</p>}
      <ul className="flex flex-col gap-3">
        {groups.map(({ cardId, conflicts }) => {
          const card = cards.find((c) => c.id === cardId);
          const title = card ? `${card.ref} · ${card.title}` : t('conflicts.unknownCard');
          const expanded = cardId !== null && open === cardId;
          return (
            <li key={cardId ?? 'none'} aria-label={title} className="flex flex-col gap-2">
              <h5 className="break-words font-semibold">{title}</h5>
              <p className="text-sm text-muted">
                {conflicts
                  .map((c) =>
                    c.field === 'deleted' ? t('hints.deletedShort') : fieldLabel(t, c.field),
                  )
                  .join(', ')}
              </p>
              {cardId && (
                <div>
                  <Button
                    variant="secondary"
                    aria-expanded={expanded}
                    aria-label={`${t(expanded ? 'hints.hide' : 'hints.show')}: ${title}`}
                    onClick={() => setOpen(expanded ? null : cardId)}
                  >
                    {t(expanded ? 'hints.hide' : 'hints.show')}
                  </Button>
                </div>
              )}
              {expanded && <SyncHints project={project.id} card={cardId} onResolved={setNotice} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
