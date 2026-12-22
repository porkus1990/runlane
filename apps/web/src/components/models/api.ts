/** Local types of `GET/PUT /api/models` (apps/server/src/runs/model-auto.ts). */
import { queryOptions } from '@tanstack/react-query';
import type { CardKind } from '@werkbank/shared';
import { api } from '../../lib/api.ts';

export const TIERS = ['small', 'default', 'strong'] as const;
export type Tier = (typeof TIERS)[number];

export interface ModelRule {
  kinds?: CardKind[];
  label?: string;
  min_chars?: number;
  tier: Tier;
}

export interface ExecutorModels {
  models: string[];
  small: string;
  default: string;
  strong: string;
}

export interface ModelConfig {
  task_ranking?: boolean;
  rules: ModelRule[];
  executors: Record<string, ExecutorModels>;
}

export const modelsQuery = queryOptions({
  queryKey: ['models'],
  queryFn: () => api<ModelConfig>('/models'),
});

/** Executor of a run without any setting; mirrors the server's fallback. */
export const FALLBACK_EXECUTOR = 'claude-code';
