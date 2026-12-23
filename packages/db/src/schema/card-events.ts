import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { JsonRecord } from '@runlane/shared';
import { cards } from './cards.ts';
import { baseColumns } from './common.ts';

export const cardEvents = sqliteTable(
  'card_events',
  {
    ...baseColumns(),
    card_id: text()
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    type: text().notNull(),
    actor: text().notNull(),
    payload: text({ mode: 'json' }).$type<JsonRecord>().notNull().default({}),
  },
  (t) => [index('card_events_card').on(t.card_id), index('card_events_created').on(t.created_at)],
);
