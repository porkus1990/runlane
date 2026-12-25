/** Queries and actions of runs (docs/api/runs.md). Changes of others arrive via SSE. */
import { useEffect, useRef } from 'react';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CostPreview, ExecutionProfile, PlanReference, Run, Runner } from '@runlane/shared';
import { api } from '../lib/api.ts';
import type { ProjectPermissions } from '../lib/permissions.ts';
import { useServerEvent } from '../lib/events.ts';

/** Lists and action responses leave the prompt out. */
export type RunSummary = Omit<Run, 'prompt'>;
export interface CardRef {
  id: string;
  ref: string;
  title: string;
}
export interface Automation {
  paused: boolean;
  daily_budget_usd: number | null;
  spent_today_usd: number;
  reserved_today_usd?: number;
  available_today_usd?: number | null;
  unknown_cost_runs?: number;
  budget_warning: boolean;
  budget_exhausted: boolean;
  max_parallel: number;
  max_runs_per_card_per_day: number;
  max_turns_per_run: number | null;
  max_tokens_per_run: number | null;
}

export interface CardRunsData {
  runs: RunSummary[];
  waiting_for: string[];
  cost?: CostPreview;
  cost_error?: string;
  capacity?: {
    eligible: string[];
    executor: string;
    status: 'online' | 'busy' | 'offline';
    profile?: ExecutionProfile | null;
    reason?: 'unknown_profile' | 'vm_unavailable' | 'no_shell_runner' | null;
  };
  /** Both missing with an older server. */
  runs_today?: { used: number; limit: number };
  last_failure?: {
    attempt: number;
    exit_reason: string;
    message?: string;
    code?: string;
    params?: unknown;
  } | null;
}

export const cardRunsQuery = (cardRef: string) =>
  queryOptions({
    queryKey: ['runs', 'card', cardRef],
    queryFn: () => api<CardRunsData>(`/cards/${cardRef}/runs`),
  });

export const runQuery = (id: string) =>
  queryOptions({
    queryKey: ['runs', 'run', id],
    queryFn: () =>
      api<{
        run: Run;
        card: CardRef;
        knowledge?: PlanReference[];
        context_stale?: boolean;
        permissions: ProjectPermissions;
      }>(`/runs/${id}`),
  });

/** Newest run of every card of a project, for the status shown on the board. */
export const projectRunsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['runs', 'project', projectId],
    queryFn: async ({ signal }) => {
      type BoardRun = Pick<
        RunSummary,
        'id' | 'card_id' | 'status' | 'executor' | 'model' | 'started_at' | 'finished_at'
      > & { exit_reason?: string | null };
      const latest: Record<string, BoardRun> = {};
      let offset: number | null = 0;
      do {
        const page: { runs: BoardRun[]; next?: number | null } = await api(
          '/runs?project_id=' + projectId + '&view=board&offset=' + offset,
          { signal },
        );
        for (const run of page.runs) latest[run.card_id] ??= run;
        offset = page.next ?? null;
      } while (offset !== null);
      return latest;
    },
  });

export const runnersQuery = queryOptions({
  queryKey: ['runners'],
  queryFn: () => api<{ runners: Runner[] }>('/runners').then((r) => r.runners),
});

export const automationQuery = queryOptions({
  queryKey: ['automation'],
  queryFn: () => api<Automation>('/automation'),
});

/** Reloads run lists when any run changed. */
export function useLiveRuns(): void {
  const client = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  useServerEvent('project.knowledge', () => {
    void client.invalidateQueries({ queryKey: ['runs', 'run'] });
  });
  useServerEvent('run', () => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      void client.invalidateQueries({ queryKey: ['runs'] });
      void client.invalidateQueries({ queryKey: ['automation'] });
    }, 75);
  });
}

export const useAutomation = (enabled = true) => useQuery({ ...automationQuery, enabled });

export type RunAction =
  | { type: 'start'; cardRef: string }
  | { type: 'interrupt'; id: string }
  | { type: 'cancel'; id: string }
  | { type: 'retry'; id: string }
  | { type: 'rework'; id: string; feedback: string }
  | { type: 'input'; id: string; text: string; question_id?: string; option_id?: string };

function send(action: RunAction) {
  const post = (path: string, body?: unknown) =>
    api<{ run: RunSummary }>(path, { method: 'POST', body });
  switch (action.type) {
    case 'start':
      return post(`/cards/${action.cardRef}/runs`);
    case 'interrupt':
      return post('/runs/' + action.id + '/interrupt');
    case 'cancel':
      return post(`/runs/${action.id}/cancel`);
    case 'retry':
      return post(`/runs/${action.id}/retry`);
    case 'rework':
      return post(`/runs/${action.id}/rework`, { feedback: action.feedback });
    case 'input':
      return post(`/runs/${action.id}/input`, {
        text: action.text,
        question_id: action.question_id,
        option_id: action.option_id,
      });
  }
}

export function useRunAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    // Runs move cards and write comments.
    onSettled: () =>
      Promise.all(
        ['runs', 'board', 'card', 'projects'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });
}
