/** `POST /projects/:id/cards/bulk` (docs/api/board.md). */
import type { CardPriority } from '@runlane/shared';
import { api } from '../lib/api.ts';

export const BULK_LIMIT = 200;

export type BulkAction =
  | { type: 'move'; column_id: string; confirm?: true }
  | { type: 'priority'; priority: CardPriority }
  | { type: 'add_label' | 'remove_label'; label: string }
  | { type: 'archive' | 'restore' };

export interface BulkResult {
  id: string;
  ref: string;
  status: 'changed' | 'skipped';
  reason?: 'unchanged' | 'archived' | 'running' | 'confirm' | 'refused';
}

export const sendBulk = (slug: string, ids: string[], action: BulkAction) =>
  api<{ results: BulkResult[] }>('/projects/' + encodeURIComponent(slug) + '/cards/bulk', {
    method: 'POST',
    body: { ids, action },
  }).then((r) => r.results);
