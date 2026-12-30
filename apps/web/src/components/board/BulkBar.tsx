import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CARD_PRIORITIES, type CardPriority, type Column } from '@runlane/shared';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BULK_LIMIT, sendBulk, type BulkAction, type BulkResult } from '../../board/bulk.ts';
import type { BoardCard } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { useConfirm } from '../Confirmation.tsx';
import { Button } from '../Button.tsx';
import { Select } from '../Select.tsx';

const TYPES = ['move', 'priority', 'add_label', 'remove_label', 'archive'] as const;
type Type = (typeof TYPES)[number];
const SKIPS = ['running', 'archived', 'unchanged', 'refused'] as const;

/** The bar below the board while cards are selected. The button names how many cards it changes. */
export function BulkBar({
  slug,
  columns,
  chosen,
  hidden,
  selectable,
  onSelectAll,
  onClear,
  onClose,
}: {
  slug: string;
  columns: Column[];
  /** The selected cards the filters show; only these are changed. */
  chosen: BoardCard[];
  /** Selected cards that the filters hide at the moment. */
  hidden: number;
  /** Cards the filters show. */
  selectable: number;
  onSelectAll: () => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('board');
  const client = useQueryClient();
  const listId = useId();
  const [type, setType] = useState<Type>('move');
  const [columnId, setColumnId] = useState('');
  const [priority, setPriority] = useState<CardPriority>('hoch');
  const [label, setLabel] = useState('');
  const run = useMutation({
    mutationFn: ({ ids, action }: { ids: string[]; action: BulkAction }) =>
      sendBulk(slug, ids, action),
    onSuccess: () => onClear(),
    onSettled: () =>
      Promise.all(
        [['board'], ['card'], ['projects']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
  const column = columns.find((c) => c.id === columnId) ?? columns[0];
  const ask = useConfirm();
  const { t: words } = useTranslation('state');
  // "Done" for cards with a working agent or an open pull request is refused without a yes.
  const done = run.variables?.action.type === 'move' ? run.variables.action.column_id : undefined;
  const refused =
    done && columns.find((c) => c.id === done)?.role === 'done'
      ? (run.data?.filter((r) => r.reason === 'refused') ?? [])
      : [];
  const finish = useMutation({
    mutationFn: async () => {
      const count = refused.length;
      const accepted = await ask({
        title: words('confirm.title'),
        message: words('confirm.bulk', { count }),
        confirmLabel: words('confirm.yes'),
      });
      if (!accepted) return;
      for (const card of refused)
        await api(`/cards/${card.ref}/move`, {
          method: 'POST',
          body: { column_id: done, confirm: true },
        });
      run.reset();
    },
    onSettled: () =>
      Promise.all(
        [['board'], ['card'], ['projects']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
  const present = [...new Set(chosen.flatMap((c) => c.labels))].sort();
  const removed = present.includes(label) ? label : (present[0] ?? '');
  const action: BulkAction | null =
    type === 'move'
      ? column
        ? { type, column_id: column.id }
        : null
      : type === 'priority'
        ? { type, priority }
        : type === 'add_label'
          ? label.trim()
            ? { type, label: label.trim() }
            : null
          : type === 'remove_label'
            ? removed
              ? { type, label: removed }
              : null
            : { type };
  const count = chosen.length;
  const tooMany = count > BULK_LIMIT;

  return (
    <section
      aria-label={t('bulk.title')}
      className="flex max-h-[45dvh] shrink-0 flex-col gap-2 overflow-y-auto border-t border-border bg-surface px-4 py-2 md:px-6"
    >
      {run.data && (
        <Result
          results={run.data}
          undo={
            run.variables.action.type === 'archive'
              ? () =>
                  run.mutate({
                    ids: run.data.filter((r) => r.status === 'changed').map((r) => r.id),
                    action: { type: 'restore' },
                  })
              : undefined
          }
          busy={run.isPending}
        />
      )}
      {refused.length > 0 && (
        <Button
          variant="secondary"
          className="self-start"
          disabled={finish.isPending}
          onClick={() => finish.mutate()}
        >
          {words('confirm.bulkButton', { count: refused.length })}
        </Button>
      )}
      {(run.error ?? finish.error) && (
        <p role="alert" className="text-danger">
          {errorText(t, run.error ?? finish.error)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3">
        <p role="status" className="font-semibold">
          {t('bulk.selected', { count })}
        </p>
        {hidden > 0 && <p className="text-sm text-muted">{t('bulk.hidden', { count: hidden })}</p>}
        <Button variant="ghost" onClick={onSelectAll} disabled={!selectable}>
          {t('bulk.all', { count: Math.min(selectable, BULK_LIMIT) })}
        </Button>
        {(count > 0 || hidden > 0) && (
          <Button variant="ghost" onClick={onClear}>
            {t('bulk.none')}
          </Button>
        )}
        <Button variant="ghost" className="ml-auto" onClick={onClose}>
          {t('bulk.close')}
        </Button>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (action && count && !tooMany && !run.isPending)
            run.mutate({ ids: chosen.map((c) => c.id), action });
        }}
      >
        <Select
          hideLabel
          label={t('bulk.action')}
          value={type}
          onChange={(e) => setType(e.target.value as Type)}
        >
          {TYPES.map((value) => (
            <option key={value} value={value}>
              {t(`bulk.type.${value}`)}
            </option>
          ))}
        </Select>
        {type === 'move' && (
          <Select
            hideLabel
            label={t('bulk.column')}
            value={column?.id ?? ''}
            onChange={(e) => setColumnId(e.target.value)}
          >
            {columns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        {type === 'priority' && (
          <Select
            hideLabel
            label={t('filter.priority')}
            value={priority}
            onChange={(e) => setPriority(e.target.value as CardPriority)}
          >
            {CARD_PRIORITIES.map((value) => (
              <option key={value} value={value}>
                {t(`priority.${value}`)}
              </option>
            ))}
          </Select>
        )}
        {type === 'add_label' && (
          <label className="min-w-0">
            <span className="sr-only">{t('filter.label')}</span>
            <input
              className="min-h-11 w-40 rounded-control border border-border bg-bg px-3"
              placeholder={t('filter.label')}
              maxLength={100}
              list={listId}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <datalist id={listId}>
              {present.map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
          </label>
        )}
        {type === 'remove_label' && (
          <Select
            hideLabel
            label={t('filter.label')}
            value={removed}
            disabled={!present.length}
            onChange={(e) => setLabel(e.target.value)}
          >
            {present.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Select>
        )}
        <Button type="submit" disabled={!action || !count || tooMany || run.isPending}>
          {t(`bulk.apply.${type}`, { count })}
        </Button>
      </form>
      {type === 'move' && column?.trigger?.on_enter === 'start_run' && (
        <p className="text-sm text-muted">{t('bulk.noStart')}</p>
      )}
      {tooMany && <p className="text-sm text-danger">{t('bulk.limit', { max: BULK_LIMIT })}</p>}
    </section>
  );
}

function Result({
  results,
  undo,
  busy,
}: {
  results: BulkResult[];
  undo: (() => void) | undefined;
  busy: boolean;
}) {
  const { t } = useTranslation('board');
  const changed = results.filter((r) => r.status === 'changed').length;
  return (
    <div role="status" aria-label={t('bulk.result')} className="flex flex-col gap-1 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <strong>{t('bulk.summary', { changed, skipped: results.length - changed })}</strong>
        {undo && changed > 0 && (
          <Button variant="secondary" onClick={undo} disabled={busy}>
            {t('bulk.undo')}
          </Button>
        )}
      </div>
      {SKIPS.map((reason) => {
        const refs = results.filter((r) => r.reason === reason).map((r) => r.ref);
        return (
          refs.length > 0 && (
            <p key={reason} className="max-h-16 overflow-y-auto [overflow-wrap:anywhere]">
              {t(`bulk.skip.${reason}`)}: {refs.join(', ')}
            </p>
          )
        );
      })}
    </div>
  );
}
