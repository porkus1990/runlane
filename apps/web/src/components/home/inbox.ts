import { groupCauses } from '../../automation/group.ts';
/**
 * "Needs you" holds decisions only: questions, open approvals, failures, blocked starts and
 * finished reviews. Cards that merely sit in a waiting or blocked column are listed separately and
 * never counted. A newer server sends that list and marks each entry; with an older one the same
 * rules are applied here.
 */
import { queryOptions } from '@tanstack/react-query';
import {
  attention,
  isCapacityWait,
  unpackWork,
  type WorkCard,
  type WorkRow,
} from '@runlane/shared/workspace';
import { api } from '../../lib/api.ts';
import { isWorking } from '../../runs/format.ts';

type Marked = WorkCard & { attention_kind?: string };
export type Reason =
  | 'question'
  | 'approval'
  | 'failed'
  | 'unfinished'
  | 'unstarted'
  | 'startBlocked'
  | 'review'
  | 'gmailDelivery';

/** The server's `attention_kind` decides; `waiting` never needs the owner. */
export function needsYou(card: Marked): Reason | null {
  switch (card.attention_kind) {
    case 'waiting':
      return null;
    case 'question':
    case 'approval':
    case 'review':
      return card.attention_kind;
    case 'failed':
      return card.unfinished ? 'unfinished' : 'failed';
    case 'delivery':
      return 'gmailDelivery';
    case 'start':
      return card.status === 'queued' ? 'startBlocked' : 'unstarted';
  }
  // An older server sends no kind: apply the same rules here.
  const reason = attention(card);
  if (reason === 'blocked') return null;
  // A start held back by budget, pause or a missing runner needs the owner; a busy one does not.
  if (reason === 'waiting')
    return card.status === 'queued' && card.queueReason && !isCapacityWait(card.queueReason)
      ? 'startBlocked'
      : null;
  return reason === 'failed' && card.unfinished ? 'unfinished' : reason;
}

const active = (card: WorkCard) =>
  !!card.status && (isWorking(card.status) || card.status === 'queued');

export function splitWork(
  cards: WorkCard[],
  listed?: WorkCard[],
  total?: number,
  due: WorkCard[] = [],
) {
  const waiting =
    listed ??
    cards.filter((c) => {
      const reason = attention(c);
      return (reason === 'waiting' || reason === 'blocked') && !needsYou(c) && !active(c);
    });
  const byId = new Map<string, WorkCard>();
  const byProject = new Map<string, WorkCard[]>();
  for (const card of cards) {
    byId.set(card.id, card);
    const list = byProject.get(card.project_id);
    if (list) list.push(card);
    else byProject.set(card.project_id, [card]);
  }
  return {
    cards,
    byId,
    byProject,
    waiting,
    due,
    waitingCount: total ?? waiting.length,
    count: groupCauses(
      cards.filter((c) => needsYou(c)),
      (c) => c,
    ).length,
    queued: cards.some((c) => c.status === 'queued'),
  };
}

type Overview = ({ rows: WorkRow[] } | { cards: WorkCard[] }) & {
  waiting?: (WorkRow | WorkCard)[];
  waiting_count?: number;
  due?: WorkRow[];
};

async function fetchInbox(signal: AbortSignal) {
  const data = await api<Overview>('/workspace?view=overview', { signal });
  const unpack = (entry: WorkRow | WorkCard) => (Array.isArray(entry) ? unpackWork(entry) : entry);
  return splitWork(
    'cards' in data ? data.cards : data.rows.map(unpackWork),
    data.waiting?.map(unpack),
    data.waiting_count,
    data.due?.map(unpackWork),
  );
}

export const inboxQuery = queryOptions({
  queryKey: ['projects', 'workspace', 'inbox'],
  queryFn: ({ signal }) => fetchInbox(signal),
});

/** The menu badge. An older server counts waiting cards too, so the list is read there instead. */
export const inboxCountQuery = queryOptions({
  queryKey: ['projects', 'counts', 'inbox'],
  queryFn: async ({ signal }) => {
    const data = await api<
      { count: number; queued: boolean; waiting_count?: number } | { cards: WorkCard[] }
    >('/workspace?view=counts', { signal });
    if ('count' in data && data.waiting_count !== undefined)
      return { count: data.count, queued: data.queued };
    const { count, queued } = await fetchInbox(signal);
    return { count, queued };
  },
});
