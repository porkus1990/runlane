import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { apiTokens } from './api-tokens.ts';
import { projects } from './projects.ts';
import { users } from './users.ts';

export const runnerPairings = sqliteTable(
  'runner_pairings',
  {
    device_hash: text().primaryKey().notNull(),
    code_hash: text().unique(),
    name: text().notNull(),
    version: text().notNull(),
    expires_at: text().notNull(),
    project_id: text().references(() => projects.id, { onDelete: 'cascade' }),
    approved_by: text().references(() => users.id, { onDelete: 'cascade' }),
    credential_hash: text(),
    token_id: text().references(() => apiTokens.id, { onDelete: 'cascade' }),
  },
  (table) => [index('runner_pairings_expiry').on(table.expires_at)],
);
