import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';
import { users } from './users.ts';

export const NOTIFICATION_SCOPES = ['mine', 'all', 'off'] as const;

/** What one account wants to hear about; without a row the defaults of its role apply. */
export const notificationPrefs = sqliteTable('notification_prefs', {
  ...baseColumns(),
  user_id: text()
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  scope: text({ enum: NOTIFICATION_SCOPES }).notNull(),
  events: text({ mode: 'json' })
    .$type<{
      waiting: boolean;
      done: boolean;
      failed: boolean;
      daily?: boolean | undefined;
      quiet?: { from: number; until: number } | undefined;
    }>()
    .notNull(),
});
