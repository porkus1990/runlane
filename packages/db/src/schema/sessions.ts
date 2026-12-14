import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';
import { users } from './users.ts';

export const sessions = sqliteTable('sessions', {
  ...baseColumns(),
  user_id: text()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  token_hash: text().notNull().unique(),
  expires_at: text().notNull(),
});
