import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { ApiScope } from '@werkbank/shared';
import { baseColumns } from './common.ts';

export const apiTokens = sqliteTable('api_tokens', {
  ...baseColumns(),
  name: text().notNull(),
  hash: text().notNull().unique(),
  scopes: text({ mode: 'json' }).$type<ApiScope[]>().notNull(),
  last_used_at: text(),
  expires_at: text(),
});
