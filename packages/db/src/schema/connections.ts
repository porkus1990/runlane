import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { CONNECTION_STATUSES, type JsonRecord } from '@werkbank/shared';
import { baseColumns } from './common.ts';
import { secrets } from './secrets.ts';

export const connections = sqliteTable('connections', {
  ...baseColumns(),
  type: text().notNull(),
  name: text().notNull(),
  config: text({ mode: 'json' }).$type<JsonRecord>().notNull().default({}),
  secret_ref: text().references(() => secrets.id, { onDelete: 'set null' }),
  status: text({ enum: CONNECTION_STATUSES }).notNull().default('unchecked'),
  scopes: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  last_checked_at: text(),
});
