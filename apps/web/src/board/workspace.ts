import { queryOptions } from '@tanstack/react-query';
import { attention, unpackWork, type WorkCard, type WorkRow } from '@runlane/shared/workspace';
import { needsYou } from '../components/home/inbox.ts';
import { isWorking } from '../runs/format.ts';
import { api } from '../lib/api.ts';
export { attention, type WorkCard };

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

/** The same rule as the inbox: a card that merely waits in a column is not "needs you". */
export function lane(c: WorkCard) {
  if (needsYou(c)) return 'attention';
  // With a state, only a working agent counts as being worked on.
  if (c.state) return c.state.id === 'run' ? 'running' : c.role === 'done' ? 'done' : 'open';
  if (c.status && (isWorking(c.status) || c.status === 'queued')) return 'running';
  return c.role === 'done' ? 'done' : 'open';
}
