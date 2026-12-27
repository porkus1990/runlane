import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiRequestError, errorText } from '../../lib/api.ts';
import {
  cardHintsQuery,
  hintResolvePath,
  projectLinksQuery,
  type HintChoice,
  type SyncHint,
} from '../../sync/api.ts';
import { useSyncLive } from '../../sync/live.ts';
import {
  canTake,
  cardOrigin,
  isSelected,
  seenHints,
  selectedHintIds,
  splitHints,
  usesHints,
} from '../../sync/view.ts';
import type { ApiCard } from '../../board/types.ts';
import { Button } from '../Button.tsx';
import { fieldLabel } from './fieldLabel.ts';
import { ResultNotice } from './ResultNotice.tsx';
import { HintField } from './HintField.tsx';
import { UnsentList } from './UnsentList.tsx';

interface Resolution {
  choice: HintChoice;
  hints: { id: string; seen: string }[];
  done: string;
}

/**
 * What the source changed on one card: per field the Runlane value next to the source value, to be taken over or
 * left. Both act at once, without a confirmation. Nothing is rendered while there is nothing to say.
 */
export function SyncHints({
  project,
  card,
  showHints = true,
  onResolved,
}: {
  project: string;
  card: string;
  /** Off for links with an older rule: their open entries are conflicts and stay in the sync dialog. */
  showHints?: boolean;
  /** For a parent that drops this panel once the last hint is gone. */
  onResolved?: (message: string) => void;
}) {
  const { t } = useTranslation('sync');
  const client = useQueryClient();
  const hints = useQuery(cardHintsQuery(project, card));
  // Only what the person ticked or unticked; a hint that arrives later gets the default.
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [notice, setNotice] = useState<string | null>(null);
  useSyncLive(project);

  const resolve = useMutation({
    mutationFn: ({ choice, hints }: Resolution) =>
      api<{ resolved: number }>(hintResolvePath(project, card), {
        method: 'POST',
        body: { choice, hints },
      }),
    onSuccess: (_data, { done }) => {
      setNotice(done);
      onResolved?.(done);
    },
    // The values changed under the hands: start from the defaults of what is read again.
    onError: (error) => {
      if (error instanceof ApiRequestError && error.code === 'sync.hint_stale')
        setChoices(new Map());
    },
    // Also after an error: a hint somebody else settled meanwhile has to disappear.
    onSettled: () =>
      Promise.all(
        [['sync'], ['board'], ['card'], ['projects']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });

  const list = showHints ? (hints.data?.hints ?? []) : [];
  const unsent = hints.data?.unsent ?? [];
  const { deleted, fields } = splitHints(list);
  const source = hints.data?.source?.name ?? t('hints.theSource');
  const selected = selectedHintIds(fields, choices);
  const names = (items: SyncHint[]) => items.map((h) => fieldLabel(t, h.field)).join(', ');
  const toggle = (id: string, on: boolean) => setChoices((current) => new Map(current).set(id, on));
  const chosenNames = () => names(fields.filter((h) => selected.includes(h.id)));
  const act = (choice: HintChoice, ids: string[], done: string) => {
    setNotice(null);
    resolve.mutate({ choice, hints: seenHints(list, ids), done });
  };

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
      {hints.isPending && showHints && (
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
                {fields.map((hint) => (
                  <HintField
                    key={hint.id}
                    hint={hint}
                    source={source}
                    checked={isSelected(hint, choices)}
                    disabled={resolve.isPending}
                    onChange={(on) => toggle(hint.id, on)}
                  />
                ))}
              </ul>
              {/* Stays at the lower edge while the fields scroll, so a phone needs no long way down. */}
              <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap gap-2 border-t border-border bg-surface px-4 py-2">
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
      {unsent.length > 0 && <UnsentList unsent={unsent} source={source} />}
      {resolve.error && (
        <p role="alert" className="text-danger">
          {errorText(t, resolve.error)}
        </p>
      )}
    </>
  );
}

/** The panel of an opened card: only for synced cards and only for leads. */
export function CardSyncHints({ card, canManage }: { card: ApiCard; canManage: boolean }) {
  const synced = card.external_ref?.provider === 'sync';
  const links = useQuery({ ...projectLinksQuery(card.project_id), enabled: synced && canManage });
  if (!synced || !canManage || !links.data) return null;
  const linkId = cardOrigin(card.external_ref ?? null, links.data)?.linkId;
  const leading = usesHints(links.data.find((l) => l.id === linkId));
  // The space separates the panel from the origin line above.
  return (
    <div className="mt-3 flex flex-col gap-3">
      <SyncHints key={card.id} project={card.project_id} card={card.id} showHints={leading} />
    </div>
  );
}
