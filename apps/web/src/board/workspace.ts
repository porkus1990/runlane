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
    const byProject = new Map<string, WorkCard[]>();
    for (const c of cards) {
      const list = byProject.get(c.project_id);
      if (list) list.push(c);
      else byProject.set(c.project_id, [c]);
    }
    return { cards, byId: new Map(cards.map((c) => [c.id, c])), byProject };
  },
});

export function lane(c: WorkCard) {
  if (attention(c)) return 'attention';
  if (c.status && (isWorking(c.status) || c.status === 'queued')) return 'running';
  return c.role === 'done' ? 'done' : 'open';
}
