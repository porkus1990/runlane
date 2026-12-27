import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import {
  cardHintsQuery,
  hintResolvePath,
  projectLinksQuery,
  type HintChoice,
  type SyncHint,
} from '../../sync/api.ts';
import { useSyncLive } from '../../sync/live.ts';
import { canTake, cardOrigin, selectedHintIds, splitHints, usesHints } from '../../sync/view.ts';
import type { ApiCard } from '../../board/types.ts';
import { Button } from '../Button.tsx';
import { Check } from '../Check.tsx';
import { fieldLabel } from './fieldLabel.ts';
import { ResultNotice } from './ResultNotice.tsx';
import { ValueBox } from './ValueBox.tsx';

interface Resolution {
  choice: HintChoice;
  ids: string[];
  done: string;
}

/**
 * What the source changed on one card: per field the Runlane value next to the source value, to be taken over or
 * left. Both act at once, without a confirmation. Nothing is rendered while there is nothing to say.
 */
export function SyncHints({
  project,
  card,
  onResolved,
}: {
  project: string;
  card: string;
  /** For a parent that drops this panel once the last hint is gone. */
  onResolved?: (message: string) => void;
}) {
  const { t } = useTranslation('sync');
  const client = useQueryClient();
  const hints = useQuery(cardHintsQuery(project, card));
  // Deselected ids are remembered, so a hint that arrives later is preselected too.
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  useSyncLive(project);

  const resolve = useMutation({
    mutationFn: ({ choice, ids }: Resolution) =>
      api<{ resolved: number }>(hintResolvePath(project, card), {
        method: 'POST',
        body: { choice, conflict_ids: ids },
      }),
    onSuccess: (_data, { done }) => {
      setNotice(done);
      onResolved?.(done);
    },
    // Also after an error: a hint somebody else settled meanwhile has to disappear.
    onSettled: () =>
      Promise.all(
        [['sync'], ['board'], ['card'], ['projects']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
  const act = (choice: HintChoice, ids: string[], done: string) => {
    setNotice(null);
    resolve.mutate({ choice, ids, done });
  };

  const list = hints.data?.hints ?? [];
  const { deleted, fields } = splitHints(list);
  const source = hints.data?.source?.name ?? t('hints.theSource');
  const selected = selectedHintIds(fields, excluded);
  const names = (items: SyncHint[]) => items.map((h) => fieldLabel(t, h.field)).join(', ');
  const toggle = (id: string, on: boolean) =>
    setExcluded((current) => {
      const next = new Set(current);
      if (on) next.delete(id);
      else next.add(id);
      return next;
    });
  const chosenNames = () => names(fields.filter((h) => selected.includes(h.id)));

  return (
    <>
      <ResultNotice message={onResolved ? null : notice} />
      {hints.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
          <span>
            {t('hints.loadFailed')} {errorText(t, hints.error)}
          </span>
          <Button variant="secondary" onClick={() => void hints.refetch()}>
            {t('hints.retry')}
          </Button>
        </div>
      )}
      {hints.isPending && (
        <p role="status" className="text-sm text-muted">
          {t('hints.loading')}
        </p>
      )}
      {list.length > 0 && (
        <section
          aria-label={t('hints.title', { source })}
          aria-busy={resolve.isPending}
          className="flex flex-col gap-3 rounded-panel border border-border bg-surface p-4"
        >
          <h3 className="font-semibold">{t('hints.title', { source })}</h3>
          {deleted && (
            <div className="flex flex-col gap-2">
              <p>{t('hints.deleted', { source })}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  disabled={resolve.isPending}
                  onClick={() => act('external', [deleted.id], t('hints.done.archived'))}
                >
                  {t('hints.archive')}
                </Button>
                <Button
                  variant="secondary"
                  disabled={resolve.isPending}
                  onClick={() => act('local', [deleted.id], t('hints.done.kept'))}
                >
                  {t('hints.keep')}
                </Button>
              </div>
            </div>
          )}
          {fields.length > 0 && (
            <>
              <p className="text-sm text-muted">{t('hints.intro')}</p>
              <ul className="flex flex-col gap-2">
                {fields.map((hint) => {
                  const field = fieldLabel(t, hint.field);
                  return (
                    <li
                      key={hint.id}
                      aria-label={field}
                      className="flex flex-col gap-1 border-t border-border pt-2"
                    >
                      <Check
                        label={field}
                        checked={!excluded.has(hint.id)}
                        disabled={resolve.isPending}
                        onChange={(on) => toggle(hint.id, on)}
                      />
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <ValueBox
                          label={t('hints.local')}
                          value={hint.local}
                          note={t('conflicts.localMissing')}
                        />
                        <ValueBox
                          label={t('hints.external', { source })}
                          value={hint.external}
                          note={t(
                            hint.external_error === 'missing'
                              ? 'conflicts.externalMissing'
                              : 'conflicts.externalUnreadable',
                          )}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={resolve.isPending || !canTake(fields, selected)}
                  onClick={() =>
                    act('external', selected, t('hints.done.taken', { fields: chosenNames() }))
                  }
                >
                  {t('hints.take')}
                </Button>
                <Button
                  variant="secondary"
                  disabled={resolve.isPending || selected.length === 0}
                  onClick={() =>
                    act('local', selected, t('hints.done.left', { fields: chosenNames() }))
                  }
                >
                  {t('hints.leave')}
                </Button>
              </div>
            </>
          )}
          {resolve.isPending && (
            <p role="status" className="text-sm text-muted">
              {t('hints.saving')}
            </p>
          )}
        </section>
      )}
      {resolve.error && (
        <p role="alert" className="text-danger">
          {errorText(t, resolve.error)}
        </p>
      )}
    </>
  );
}

/** The panel of an opened card: only for synced cards of a leading Runlane board, and only for leads. */
export function CardSyncHints({ card, canManage }: { card: ApiCard; canManage: boolean }) {
  const synced = card.external_ref?.provider === 'sync';
  const links = useQuery({ ...projectLinksQuery(card.project_id), enabled: synced && canManage });
  if (!synced || !canManage) return null;
  const linkId = cardOrigin(card.external_ref ?? null, links.data)?.linkId;
  if (!usesHints(links.data?.find((l) => l.id === linkId))) return null;
  return <SyncHints key={card.id} project={card.project_id} card={card.id} />;
}
