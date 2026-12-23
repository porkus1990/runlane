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
  /** Last activity, written at most once a minute; null for sessions older than the column. */
  last_used_at: text(),
  /** Browser and OS family only, never the full user agent. */
  device: text(),
  /** Shortened client address (/24 or /48), never the full one. */
  ip_prefix: text(),
});
