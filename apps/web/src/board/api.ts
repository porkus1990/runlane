/** Queries and mutations of the board. Changes of others arrive via SSE, see `live.ts`. */
import { activeLanguage } from '../i18n/index.ts';
import { queryOptions, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  CardCreate,
  CardUpdate,
  ColumnCreate,
  ColumnUpdate,
  ProjectCreate,
} from '@runlane/shared';
import type { CompleteAsker } from '../automation/state/confirmComplete.ts';
import { api, ApiRequestError } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import { fetchPagedList } from '../lib/paged.ts';
import { applyMove, type MoveTarget } from './move.ts';
import { sendComment, type OutgoingComment } from './send-comment.ts';
import type { ApiCard, BoardCard, BoardData, CardDetail, ProjectSummary } from './types.ts';

export const projectsQuery = queryOptions({
  queryKey: ['projects'],
  queryFn: ({ signal }) =>
    api<{ projects: ProjectSummary[] }>('/projects', { signal }).then((r) => r.projects),
});

/** Cards of all projects that wait for the owner. */
export const waitingQuery = queryOptions({
  queryKey: ['projects', 'waiting'],
  queryFn: () => fetchPagedList<'cards', ApiCard>('/cards?role=waiting', 'cards'),
});

export const boardQuery = (slug: string) =>
  queryOptions({
    queryKey: ['board', slug],
    queryFn: async ({ signal }) => {
      const path =
        '/projects/' + encodeURIComponent(slug) + '/board?view=compact&limit=1000&offset=';
      type Page = BoardData & { next?: number | null };
      const first = await api<Page>(path + 0, { signal });
      const cards = [...first.cards];
      let next = first.next;
      while (next != null) {
        const more: Page = await api(path + next, { signal });
        cards.push(...more.cards);
        next = more.next;
      }
      if (new Set(cards.map((c) => c.id)).size !== cards.length)
        throw new Error('Board changed during pagination');
      return { ...first, cards };
    },
  });

export const cardQuery = (ref: string) =>
  queryOptions({
    queryKey: ['card', ref.toUpperCase()],
    queryFn: () => api<CardDetail>(`/cards/${encodeURIComponent(ref)}`),
  });

export function useCreateProject() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: ProjectCreate) =>
      api('/projects', { method: 'POST', body: { ...body, locale: activeLanguage() } }),
    onSuccess: () => client.invalidateQueries({ queryKey: projectsQuery.queryKey }),
  });
}

/** Puts a changed card into every cache that shows it, so the UI does not wait for a refetch. */
function patchCaches(client: QueryClient, ref: string, patch: Partial<ApiCard>) {
  client.setQueriesData<BoardData>({ queryKey: ['board'] }, (board) =>
    board
      ? {
          ...board,
          cards: board.cards.map((c) =>
            c.ref === ref ? { ...c, ...(patch as Partial<BoardCard>) } : c,
          ),
        }
      : undefined,
  );
  client.setQueryData<CardDetail>(cardQuery(ref).queryKey, (detail) =>
    detail ? { ...detail, card: { ...detail.card, ...patch } } : undefined,
  );
}

const refresh = (client: QueryClient) =>
  Promise.all(
    [['board'], ['card'], ['projects']].map((queryKey) => client.invalidateQueries({ queryKey })),
  );

/** A change plus the values it is based on; the server refuses it if those are outdated. */
export type CardPatch = CardUpdate & { expected?: Record<string, unknown> };

export function useUpdateCard(ref: string) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ['card-update', ref],
    // Changes of one card are sent one after the other.
    scope: { id: `card:${ref}` },
    // A short gap in the network (phone) must not cost the typed text.
    retry: (count, error) => count < 3 && error instanceof ApiRequestError && error.status === 0,
    mutationFn: (patch: CardPatch) => api(`/cards/${ref}`, { method: 'PATCH', body: patch }),
    onMutate: ({ expected: _expected, ...patch }) => {
      const card = client.getQueryData<CardDetail>(cardQuery(ref).queryKey)?.card;
      const before = card
        ? Object.fromEntries(Object.keys(patch).map((key) => [key, card[key as keyof ApiCard]]))
        : undefined;
      patchCaches(client, ref, patch);
      return before;
    },
    // The refused value must not look stored, also while the server cannot be read again.
    onError: (_error, _patch, before) => before && patchCaches(client, ref, before),
    onSettled: () => refresh(client),
  });
}

/** Changes single agent settings; the server merges them into the stored ones. */
export function useUpdateAgentConfig(ref: string) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ['agent-config', ref],
    scope: { id: `card:${ref}` },
    retry: (count, error) => count < 3 && error instanceof ApiRequestError && error.status === 0,
    mutationFn: (patch: Record<string, unknown>) =>
      api(`/cards/${ref}/agent-config`, { method: 'PATCH', body: patch }),
    onSettled: () =>
      Promise.all([refresh(client), client.invalidateQueries({ queryKey: ['runs', 'card', ref] })]),
  });
}

export function useMoveCard(
  slug: string,
  /** Asks before "Done" ends a working agent or leaves a pull request open. */
  confirmed: CompleteAsker = (_ref, send) => send(false),
) {
  const client = useQueryClient();
  return useMutation({
    scope: { id: `board:${slug}` },
    // Into "Done" with a working agent or an open pull request asks first; "no" puts the card back.
    mutationFn: ({ card, target }: { card: BoardCard; target: MoveTarget }) =>
      confirmed(card.ref, (confirm) =>
        api(`/cards/${card.ref}/move`, {
          method: 'POST',
          body: confirm ? { ...target, confirm } : target,
        }),
      ),
    // Not async: the card has to be at its new place in the same frame in which the drag ends.
    onMutate: ({ card, target }) => {
      const { queryKey } = boardQuery(slug);
      void client.cancelQueries({ queryKey });
      client.setQueryData<BoardData>(queryKey, (board) =>
        board ? { ...board, cards: applyMove(board.cards, card.id, target) } : undefined,
      );
    },
    onSettled: () => refresh(client),
  });
}

export function useCreateCard(slug: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CardCreate) =>
      api<{ card: ApiCard }>(`/projects/${slug}/cards`, { method: 'POST', body }),
    onSettled: () => refresh(client),
  });
}

export function useAddComment(ref: string) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ['comment', ref],
    // Short: the field is locked meanwhile. Without network the retries wait for it anyway.
    retry: (count, error) => count < 2 && error instanceof ApiRequestError && error.status === 0,
    retryDelay: (attempt) => 500 * (attempt + 1),
    mutationFn: (outgoing: OutgoingComment) =>
      sendComment(ref, client.getQueryData(meQuery.queryKey)?.id, outgoing),
    onSuccess: ({ comment }) => {
      // Known at once, also if reading the card again fails: the same text may follow.
      client.setQueryData<CardDetail>(cardQuery(ref).queryKey, (detail) =>
        !detail || detail.comments.some((c) => c.id === comment.id)
          ? detail
          : { ...detail, comments: [...detail.comments, comment] },
      );
      return refresh(client);
    },
  });
}

export type ColumnChange =
  | { type: 'create'; input: ColumnCreate }
  | { type: 'update'; id: string; patch: ColumnUpdate }
  | { type: 'move'; id: string; after_id: string | null; before_id: string | null }
  | { type: 'delete'; id: string; move_to: string | null };

export function useColumnChange(slug: string) {
  const client = useQueryClient();
  return useMutation({
    scope: { id: `board:${slug}` },
    mutationFn: (change: ColumnChange) => {
      switch (change.type) {
        case 'create':
          return api(`/projects/${slug}/columns`, { method: 'POST', body: change.input });
        case 'update':
          return api(`/columns/${change.id}`, { method: 'PATCH', body: change.patch });
        case 'move':
          return api(`/columns/${change.id}/move`, {
            method: 'POST',
            body: { after_id: change.after_id, before_id: change.before_id },
          });
        case 'delete':
          return api(`/columns/${change.id}${change.move_to ? `?move_to=${change.move_to}` : ''}`, {
            method: 'DELETE',
          });
      }
    },
    onMutate: async (change) => {
      if (change.type !== 'move') return;
      const { queryKey } = boardQuery(slug);
      await client.cancelQueries({ queryKey });
      client.setQueryData<BoardData>(queryKey, (board) => {
        const moved = board?.columns.find((c) => c.id === change.id);
        if (!board || !moved) return board;
        const rest = board.columns.filter((c) => c !== moved);
        const after = rest.findIndex((c) => c.id === change.after_id);
        const before = rest.findIndex((c) => c.id === change.before_id);
        const index = after >= 0 ? after + 1 : before >= 0 ? before : rest.length;
        return { ...board, columns: rest.toSpliced(index, 0, moved) };
      });
    },
    onSettled: () => refresh(client),
  });
}
