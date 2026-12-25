/** Approvals: what waits for the owner, and the decisions. Live via `approval.*` events. */
import { activeLanguage } from '../i18n/index.ts';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type { Approval } from '@runlane/shared';
import { api } from '../lib/api.ts';
import { useServerEvent } from '../lib/events.ts';

export type ApiApproval = Approval & {
  can_decide?: boolean;
  /** Four eyes (HS-12): the caller started the run and may not approve. */
  four_eyes_blocked?: boolean;
  /** Expired while its run still waits. */
  paused: boolean;
  card: { id: string; ref: string; title: string };
  project: { slug: string; name: string };
};

const list = (query: string) =>
  api<{ approvals: ApiApproval[] }>(`/approvals?${query}`).then((r) => r.approvals);

/** The open list is read with this limit; the server has no cursor for approvals. */
export const APPROVAL_LIMIT = 200;

export const openApprovalsQuery = queryOptions({
  queryKey: ['approvals', 'open'],
  queryFn: () => list(`open=1&limit=${APPROVAL_LIMIT}`),
});

export const cardApprovalsQuery = (ref: string) =>
  queryOptions({
    queryKey: ['approvals', 'card', ref],
    queryFn: () => list(`card=${encodeURIComponent(ref)}`),
  });

export const approvalQuery = (id: string) =>
  queryOptions({
    queryKey: ['approvals', 'one', id],
    queryFn: () =>
      api<{ approval: ApiApproval }>(`/approvals/${encodeURIComponent(id)}`).then(
        (r) => r.approval,
      ),
  });

export function useLiveApprovals(): void {
  const client = useQueryClient();
  useServerEvent('approval', () => void client.invalidateQueries({ queryKey: ['approvals'] }));
  useServerEvent('run', () => void client.invalidateQueries({ queryKey: ['approvals'] }));
}

export interface Decision {
  decision: 'approved' | 'rejected';
  hash: string;
  note: string | null;
  input?: Record<string, unknown>;
}

export function useDecide(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Decision) =>
      api(`/approvals/${id}/decision`, {
        method: 'POST',
        body: { ...body, locale: activeLanguage() },
      }),
    onSettled: () => client.invalidateQueries({ queryKey: ['approvals'] }),
  });
}

export function useResume(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api(`/approvals/${id}/resume`, { method: 'POST' }),
    onSettled: () => client.invalidateQueries({ queryKey: ['approvals'] }),
  });
}
