import { queryOptions } from '@tanstack/react-query';
import { attention, unpackWork, type WorkCard, type WorkRow } from '@werkbank/shared/workspace';
import { api } from '../lib/api.ts';
import { isWorking } from '../runs/format.ts';
export { attention, type WorkCard };

export const countQuery = queryOptions({
  queryKey: ['projects', 'counts'],
  queryFn: async ({ signal }) => {
    const data = await api<{ count: number; queued: boolean } | { cards: WorkCard[] }>(
      '/workspace?view=counts',
      { signal },
    );
    return 'cards' in data
      ? {
          count: data.cards.filter(attention).length,
          queued: data.cards.some((c) => c.status === 'queued'),
        }
      : data;
  },
});
export const workspaceQuery = queryOptions({
  queryKey: ['projects', 'workspace'],
  queryFn: async ({ signal }) => {
    const cards: WorkCard[] = [];
    const seen = new Set<string>();
    let offset: number | null = 0;
    do {
      const row: { rows: WorkRow[]; next: number | null } | { cards: WorkCard[] } = await api(
        '/workspace?view=compact&limit=1000&offset=' + offset,
        { signal },
      );
      const page = 'cards' in row ? row.cards : row.rows.map(unpackWork);
      for (const card of page) {
        if (seen.has(card.id)) throw new Error('Workspace changed during pagination');
        seen.add(card.id);
        cards.push(card);
      }
      offset = 'next' in row ? row.next : null;
    } while (offset !== null);
    return indexWork(cards);
  },
});

/** The overview renders work that needs attention and active jobs, not every card. */
export const overviewQuery = queryOptions({
  queryKey: ['projects', 'workspace', 'overview'],
  queryFn: async ({ signal }) => {
    const data = await api<{ rows: WorkRow[] } | { cards: WorkCard[] }>(
      '/workspace?view=overview',
      { signal },
    );
    const work = indexWork('cards' in data ? data.cards : data.rows.map(unpackWork));
    return {
      ...work,
      count: work.cards.filter(attention).length,
      queued: work.cards.some((c) => c.status === 'queued'),
    };
  },
});

function indexWork(cards: WorkCard[]) {
  const byProject = new Map<string, WorkCard[]>();
  const byId = new Map<string, WorkCard>();
  for (const card of cards) {
    byId.set(card.id, card);
    const list = byProject.get(card.project_id);
    if (list) list.push(card);
    else byProject.set(card.project_id, [card]);
  }
  return { cards, byId, byProject };
}

export function lane(c: WorkCard) {
  if (attention(c)) return 'attention';
  if (c.status && (isWorking(c.status) || c.status === 'queued')) return 'running';
  return c.role === 'done' ? 'done' : 'open';
}
