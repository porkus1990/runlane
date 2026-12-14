import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import {
  RUNNER_KINDS,
  RUNNER_STATUSES,
  type RunnerCapabilities,
  type RunnerLimits,
} from '@werkbank/shared';
import { apiTokens } from './api-tokens.ts';
import { baseColumns } from './common.ts';

export const runners = sqliteTable('runners', {
  ...baseColumns(),
  name: text().notNull().unique(),
  kind: text({ enum: RUNNER_KINDS }).notNull(),
  token_id: text().references(() => apiTokens.id, { onDelete: 'set null' }),
  capabilities: text({ mode: 'json' }).$type<RunnerCapabilities>().notNull(),
  limits: text({ mode: 'json' }).$type<RunnerLimits>().notNull(),
  status: text({ enum: RUNNER_STATUSES }).notNull().default('offline'),
  last_seen_at: text(),
  version: text(),
});
