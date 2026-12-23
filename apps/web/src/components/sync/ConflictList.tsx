import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { Project } from '@runlane/shared';
import type { ApiCard } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import {
  conflictValuesPath,
  projectConflictsQuery,
  type ConflictValues,
  type SyncConflict,
} from '../../sync/api.ts';
import { groupConflicts } from '../../sync/view.ts';
import { Button } from '../Button.tsx';
import { useConfirm } from '../ConfirmDialog.tsx';

/** Value text is shown as plain text only (never as markup), long lines wrap. */
function ValueBox({ label, value, note }: { label: string; value: string | null; note?: string }) {
  const { t } = useTranslation('sync');
  return (
    <div className="min-w-0 flex-1">
      <h6 className="text-xs font-semibold text-muted">{label}</h6>
      {value === null ? (
        <p className="text-sm text-warning">{note}</p>
      ) : (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-control bg-surface-2 p-2 text-sm">
          {value === '' ? t('conflicts.empty') : value}
        </pre>
      )}
    </div>
  );
}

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
  const { ask, dialog } = useConfirm();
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
      {dialog}
    </li>
  );
}

/** Field names of the engine: `title`, `text`, `status`, ... or `custom:<key>`. */
function fieldLabel(t: TFunction<'sync'>, field: string): string {
  if (field.startsWith('custom:')) return t('conflicts.fields.custom', { key: field.slice(7) });
  return t(`conflicts.fields.${field}`, { defaultValue: field });
}

/**
 * Open conflicts of a project grouped by card: each shows "ours" next to "external" (read afresh, plain text)
 * and can be settled for one side after a confirmation.
 */
export function ConflictList({
  project,
  cards,
}: {
  project: Project;
  cards: Pick<ApiCard, 'id' | 'ref' | 'title'>[];
}) {
  const { t } = useTranslation('sync');
  const conflicts = useQuery(projectConflictsQuery(project.id));
  const groups = groupConflicts(conflicts.data ?? []);
  const [notice, setNotice] = useState<string | null>(null);
  return (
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
  );
}
