import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Project } from '@runlane/shared';
import type { ApiCard } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import {
  conflictValuesPath,
  projectConflictsQuery,
  type ConflictValues,
  type HintOverview,
  type ProjectLink,
  type SyncConflict,
} from '../../sync/api.ts';
import { groupConflicts, splitByRule, usesHints } from '../../sync/view.ts';
import { Button } from '../Button.tsx';
import { useConfirm } from '../Confirmation.tsx';
import { fieldLabel } from './fieldLabel.ts';
import { HintList } from './HintList.tsx';
import { ValueBox } from './ValueBox.tsx';

function ConflictItem({
  project,
  conflict,
  cardTitle,
  onResolved,
}: {
  project: Project;
  conflict: SyncConflict;
  cardTitle: string;
  onResolved: (message: string) => void;
}) {
  const { t } = useTranslation('sync');
  const client = useQueryClient();
  const ask = useConfirm();
  const base = conflictValuesPath(project.id, conflict.id);
  const values = useQuery({
    queryKey: ['sync', 'conflict-values', conflict.id],
    queryFn: () => api<{ values: ConflictValues }>(`${base}/values`).then((r) => r.values),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const field = fieldLabel(t, conflict.field);
  const resolve = useMutation({
    mutationFn: (choice: 'external' | 'local') =>
      api(`${base}/resolve`, { method: 'POST', body: { choice } }),
    onSuccess: async (_data, choice) => {
      await client.invalidateQueries({ queryKey: ['sync'] });
      await client.invalidateQueries({ queryKey: ['board'] });
      await client.invalidateQueries({ queryKey: ['card'] });
      onResolved(t(`conflicts.resolved.${choice}`, { field, card: cardTitle }));
    },
  });
  const choose = async (choice: 'external' | 'local') => {
    const ok = await ask({
      message: t(`conflicts.confirm.${choice}`, { field, card: cardTitle }),
      confirmLabel: t(`conflicts.choose.${choice}`),
    });
    if (ok) resolve.mutate(choice);
  };
  const externalNote = t(
    values.data?.external_error === 'missing'
      ? 'conflicts.externalMissing'
      : 'conflicts.externalUnreadable',
  );
  return (
    <li className="flex flex-col gap-2 rounded-control border border-border p-2">
      <p className="font-medium">{t('conflicts.field', { field })}</p>
      {values.isPending && <p role="status">{t('conflicts.loading')}</p>}
      {values.isError && (
        <p role="alert" className="text-danger">
          {t('conflicts.loadFailed')} {errorText(t, values.error)}
        </p>
      )}
      {values.data && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <ValueBox
            label={t('conflicts.local')}
            value={values.data.local}
            note={t('conflicts.localMissing')}
          />
          <ValueBox
            label={t('conflicts.external')}
            value={values.data.external}
            note={externalNote}
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={resolve.isPending}
          onClick={() => void choose('local')}
        >
          {t('conflicts.choose.local')}
        </Button>
        <Button
          variant="secondary"
          disabled={resolve.isPending}
          onClick={() => void choose('external')}
        >
          {t('conflicts.choose.external')}
        </Button>
      </div>
      {resolve.error && (
        <p role="alert" className="text-danger">
          {errorText(t, resolve.error)}
        </p>
      )}
    </li>
  );
}

/**
 * Open conflicts of a project grouped by card: each shows "ours" next to "external" (read afresh, plain text)
 * and can be settled for one side after a confirmation. Entries of links where Runlane leads are hints and are
 * listed on their own.
 */
export function ConflictList({
  project,
  cards,
  links,
  overview,
}: {
  project: Project;
  cards: Pick<ApiCard, 'id' | 'ref' | 'title'>[];
  links: ProjectLink[];
  overview: HintOverview[];
}) {
  const { t } = useTranslation('sync');
  const conflicts = useQuery(projectConflictsQuery(project.id));
  const split = splitByRule(conflicts.data ?? [], links);
  const groups = groupConflicts(split.conflicts);
  const [notice, setNotice] = useState<string | null>(null);
  const leading = links.some(usesHints);
  // The conflict list stays away while every link is led by Runlane and nothing else is open.
  const classic = !links.every(usesHints) || split.conflicts.length > 0 || notice !== null;
  const list = classic ? (
    <section aria-label={t('conflicts.title')} className="flex flex-col gap-2">
      <h4 className="font-semibold">{t('conflicts.title')}</h4>
      {conflicts.error && (
        <p role="alert" className="text-danger">
          {errorText(t, conflicts.error)}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-success">
          {notice}
        </p>
      )}
      {conflicts.data && groups.length === 0 && (
        <p role="status" className="text-sm text-muted">
          {t('conflicts.none')}
        </p>
      )}
      <ul className="flex flex-col gap-3">
        {groups.map((group) => {
          const card = cards.find((c) => c.id === group.cardId);
          const title = card ? `${card.ref} · ${card.title}` : t('conflicts.unknownCard');
          return (
            <li key={group.cardId ?? 'none'} aria-label={title} className="flex flex-col gap-2">
              <h5 className="break-words font-semibold">{title}</h5>
              <ul className="flex flex-col gap-2">
                {group.conflicts.map((conflict) => (
                  <ConflictItem
                    key={conflict.id}
                    project={project}
                    conflict={conflict}
                    cardTitle={card?.title ?? ''}
                    onResolved={setNotice}
                  />
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;
  return (
    <>
      {conflicts.data && (leading || overview.some((c) => c.unsent > 0)) && (
        <HintList
          project={project}
          cards={cards}
          hints={split.hints}
          overview={overview}
          links={links}
        />
      )}
      {!classic && conflicts.error && (
        <p role="alert" className="text-danger">
          {errorText(t, conflicts.error)}
        </p>
      )}
      {list}
    </>
  );
}
