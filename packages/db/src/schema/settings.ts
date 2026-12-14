import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';

export const settings = sqliteTable('settings', {
  ...baseColumns(),
  key: text().notNull().unique(),
  /** Nullable because a JSON `null` value is stored as SQL NULL. */
  value: text({ mode: 'json' }).$type<unknown>(),
});
