import { queryOptions, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  AutomationIntent,
  AutomationPolicy,
  AutomationCommand,
} from '@runlane/shared/automation';
import type { CardState } from '@runlane/shared/work-state';
import { api } from '../lib/api.ts';
import { isPractice } from '../lib/practice.ts';

export interface ProjectAutomation {
  policy: AutomationPolicy;
  can_manage: boolean;
  preview: { existing: number; active: number; eligible: number };
  intents: AutomationIntent[];
}

export interface TicketAutomation {
  decision?: {
    question_id: string;
    question: string;
    options: string[];
    consequence: string;
    recommended: string | null;
    responsible: string;
  } | null;
  sources?: {
    evidence: { provider: string; ref: string }[];
    feedback: {
      state: 'disabled' | 'unsupported' | 'pending' | 'sent' | 'uncertain' | 'blocked' | 'managed';
      provider: string;
    } | null;
    classification: {
      kind: string;
      goal: string;
      capabilities: string[];
      criteria: string[];
      assumptions: string[];
      question: string | null;
    } | null;
  };

  /** The one state of the card; missing with an older server or without an order. */
  state?: CardState | null;
  cost?: { spent: number; reserved: number; uncertain: boolean } | null;
  plan_id?: string | null;
  policy: AutomationPolicy;
  can_manage: boolean;
  intent: AutomationIntent | null;
}

export type OrderAction = AutomationCommand['action'];

export const policyPath = (id: string) => '/projects/' + encodeURIComponent(id) + '/automation';
const ticketPath = (id: string) => '/cards/' + encodeURIComponent(id) + '/automation';

export const activeOrder = (intent?: AutomationIntent | null) =>
  !!intent && !['done', 'observed', 'revoked'].includes(intent.state);

export const policyExpired = (policy: AutomationPolicy) =>
  !!policy.valid_until && Date.parse(policy.valid_until) <= Date.now();

export const policyQuery = (id: string, enabled = true) =>
  queryOptions({
    queryKey: ['task-automation', 'project', id],
    enabled: enabled && !!id && !isPractice,
    staleTime: 5000,
    retry: false,
    queryFn: ({ signal }) => api<ProjectAutomation>(policyPath(id), { signal }),
  });

export const orderQuery = (id: string, enabled = true) =>
  queryOptions<TicketAutomation>({
    queryKey: ['task-automation', 'card', id],
    enabled: enabled && !isPractice,
    staleTime: 1500,
    refetchInterval: (q) => (activeOrder(q.state.data?.intent) ? 6000 : false),
    retry: false,
    queryFn: ({ signal }) => api<TicketAutomation>(ticketPath(id), { signal }),
  });

export function refreshOrders(client: QueryClient) {
  return Promise.all(
    ['task-automation', 'projects', 'board', 'card', 'runs'].map((k) =>
      client.invalidateQueries({ queryKey: [k] }),
    ),
  );
}

export function useOrderAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: AutomationCommand }) =>
      api<TicketAutomation>(ticketPath(id), { method: 'POST', body }),
    onSuccess: (data, { id }) => client.setQueryData(orderQuery(id).queryKey, data),
    // A dropped reply might have been committed. Re-read before offering another operation.
    onSettled: () => refreshOrders(client),
  });
}
