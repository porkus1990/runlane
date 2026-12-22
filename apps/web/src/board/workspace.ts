import { queryOptions } from '@tanstack/react-query';
import type { ColumnRole, RunStatus } from '@werkbank/shared';
import { api } from '../lib/api.ts';
import { isWorking } from '../runs/format.ts';

export interface WorkCard {
  id: string;
  project_id: string;
  title: string;
  ref: string;
  status: RunStatus | null;
  role: ColumnRole;
  pending: boolean;
  queueReason?: 'offline' | 'busy' | 'budget' | 'paused';
  scheduled: boolean;
  blocked: boolean;
  accepted?: boolean;
  hint?: string | null;
  missingRunner?: boolean;
  missingBody: boolean;
  missingRepo: boolean;
}
export const workspaceQuery = queryOptions({
  queryKey: ['projects', 'workspace'],
  queryFn: async () => {
    const { cards } = await api<{ cards: WorkCard[] }>('/workspace');
    const byProject = new Map<string, WorkCard[]>();
    for (const c of cards) {
      const list = byProject.get(c.project_id);
      if (list) list.push(c);
      else byProject.set(c.project_id, [c]);
    }
    return { cards, byId: new Map(cards.map((c) => [c.id, c])), byProject };
  },
});

export function attention(
  c: WorkCard,
): 'unstarted' | 'question' | 'approval' | 'failed' | 'review' | 'waiting' | 'blocked' | null {
  if (c.status === 'queued' && c.queueReason) return 'waiting';
  if (c.pending) return null;
  if (c.blocked) return 'unstarted';
  if (c.status === 'needs_input') return 'question';
  if (c.status === 'awaiting_approval') return 'approval';
  if (c.status && (isWorking(c.status) || c.status === 'queued')) return null;
  if (c.role === 'done') return null;
  if (c.status === 'failed' || c.status === 'timed_out') return 'failed';
  if (c.role === 'review' || c.role === 'waiting' || c.role === 'blocked') return c.role;
  return null;
}

export function lane(c: WorkCard) {
  if (attention(c)) return 'attention';
  if (c.status && (isWorking(c.status) || c.status === 'queued')) return 'running';
  return c.role === 'done' ? 'done' : 'open';
}
