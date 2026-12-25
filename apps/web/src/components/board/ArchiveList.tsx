import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNotice } from '../../app/notice.ts';
import type { Filters } from '../../board/filters.ts';
import type { ApiCard } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';

interface Page {
  cards: ApiCard[];
  next_cursor: string | null;
}

/** The board filters, as far as the card list of the server knows them. */
function archiveQuery(filters: Filters): string {
  const params = new URLSearchParams({ archived: 'true', limit: '50' });
  const q = filters.q.trim();
  if (q) params.set('q', q);
  if (filters.label) params.set('label', filters.label);
  if (filters.kind) params.set('kind', filters.kind);
  if (filters.priority) params.set('priority', filters.priority);
  if (filters.role) params.set('role', filters.role);
  if (filters.agentOnly) params.set('assignee', 'agent');
  if (filters.mine && filters.userId) params.set('assignee', `user:${filters.userId}`);
  return params.toString();
}

/** Archived cards of a project, latest change first. Restoring needs the right to edit. */
export function ArchiveList({
  slug,
  filters,
  canEdit,
  onOpen,
}: {
  slug: string;
  filters: Filters;
  canEdit: boolean;
  onOpen: (ref: string) => void;
}) {
  const { t, i18n } = useTranslation('board');
  const notify = useNotice();
  const client = useQueryClient();
  const query = archiveQuery(filters);
  // Under `projects`, so that live changes of cards read the list again.
  const list = useInfiniteQuery({
    queryKey: ['projects', 'archive', slug, query],
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) =>
      api<Page>(
        '/projects/' +
          encodeURIComponent(slug) +
          '/cards?' +
          query +
          (pageParam ? '&cursor=' + encodeURIComponent(pageParam) : ''),
        { signal },
      ),
    getNextPageParam: (page) => page.next_cursor || undefined,
  });
  const restore = useMutation({
    mutationFn: (card: ApiCard) =>
      api(`/cards/${card.ref}`, { method: 'PATCH', body: { archived: false } }),
    onSuccess: (_result, card) => notify(t('archive.restored', { ref: card.ref })),
    onSettled: () =>
      Promise.all(
        [['board'], ['card'], ['projects']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
  // Archived cards are never due.
  const cards = filters.due ? [] : list.data?.pages.flatMap((page) => page.cards);
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const error = list.error ?? restore.error;
  const filtered = !!filters.due || query !== 'archived=true&limit=50';

  return (
    <section
      aria-label={t('archive.title')}
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pb-4 md:px-6"
    >
      <h2 className="font-semibold">{t('archive.title')}</h2>
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      {list.isPending && <p className="text-muted">{t('common:loading')}</p>}
      {cards?.length === 0 && (
        <p className="text-muted">{t(filtered ? 'archive.noMatch' : 'archive.empty')}</p>
      )}
      <ul className="flex flex-col gap-2">
        {cards?.map((card) => (
          <li
            key={card.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-border bg-surface px-3 py-2"
          >
            <button
              type="button"
              className="min-h-11 min-w-0 flex-1 basis-56 cursor-pointer text-left"
              onClick={() => onOpen(card.ref)}
            >
              <span className="block truncate">
                <span className="text-sm text-muted">{card.ref}</span> {card.title}
              </span>
              <span className="block text-xs text-muted">
                {t('archive.changed', { when: when.format(new Date(card.updated_at)) })}
              </span>
            </button>
            {canEdit && (
              <Button
                variant="secondary"
                aria-label={t('archive.restoreCard', { ref: card.ref })}
                disabled={restore.isPending}
                onClick={() => restore.mutate(card)}
              >
                {t('archive.restore')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {!filters.due && list.hasNextPage && (
        <Button
          variant="ghost"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {t('archive.more')}
        </Button>
      )}
    </section>
  );
}
