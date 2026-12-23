import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';

/**
 * Keys of events that were already handled (Stripe events, incoming webhook drafts). Unlike
 * `settings` they expire, so the retention service can remove them.
 */
export const eventMarks = sqliteTable(
  'event_marks',
  {
    ...baseColumns(),
    key: text().notNull().unique(),
    value: text({ mode: 'json' }).$type<unknown>(),
    expires_at: text().notNull(),
  },
  (t) => [index('event_marks_expires').on(t.expires_at)],
);
