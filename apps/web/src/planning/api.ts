import { requestId } from '../lib/request-id.ts';
import { useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  Card,
  KnowledgeVersion,
  PlanHandoffSummary,
  PlanQuote,
  PlanRevision,
  ProjectPlan,
} from '@runlane/shared';
import { api } from '../lib/api.ts';

export interface PlanningPermissions {
  edit: boolean;
  manage: boolean;
  review: boolean;
}
export interface PlansResponse {
  plans: ProjectPlan[];
  enabled: boolean;
  permissions: PlanningPermissions;
}
export interface PlanResponse {
  plan: ProjectPlan;
  revision: PlanRevision;
  preview: {
    estimate: PlanQuote;
    source: Pick<Card, 'id' | 'title' | 'body' | 'acceptance'> | null;
    digest: string | null;
    blocked: string | null;
  };
  history: { revision: number; created_at: string; approved_by: string | null }[];
  cards: {
    key: string;
    card_id: string;
    status: string;
    run_id: string | null;
    inputs_ready: boolean;
    can_release: boolean;
    published: boolean;
    handoff: PlanHandoffSummary | null;
  }[];
  paused: boolean;
  runners: {
    id: string;
    name: string;
    status: string;
    executors: string[];
    tools: string[];
    slots: number;
  }[];
}
export interface KnowledgeResponse {
  entries: KnowledgeVersion[];
  active: { entry_id: string; version: number }[];
  conflicts: string[][];
  permissions: PlanningPermissions;
}

export const projectPath = (slug: string) => '/projects/' + encodeURIComponent(slug);
export const planPath = (id: string) => '/plans/' + encodeURIComponent(id);

export function usePlanningAction<T>(slug: string, success?: (data: T) => void) {
  const operation = useRef<{ payload: string; id: string } | null>(null);
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      path,
      body,
      method = 'POST',
    }: {
      path: string;
      body: object;
      method?: string;
    }) => {
      const payload = JSON.stringify([path, body, method]);
      if (operation.current?.payload !== payload) {
        operation.current = { payload, id: requestId() };
      }
      return api<T>(path, {
        method,
        body: method === 'POST' ? { ...body, operation_id: operation.current.id } : body,
      });
    },
    onSuccess: async (data) => {
      operation.current = null;
      success?.(data);
      await client.invalidateQueries({ queryKey: ['planning', slug] });
    },
  });
}
