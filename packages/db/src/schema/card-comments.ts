import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { COMMENT_KINDS } from '@runlane/shared';
import { cards } from './cards.ts';
import { baseColumns } from './common.ts';

export const cardComments = sqliteTable(
  'card_comments',
  {
    ...baseColumns(),
    card_id: text()
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    author: text().notNull(),
    body: text().notNull(),
    kind: text({ enum: COMMENT_KINDS }).notNull().default('comment'),
    /** Code and parameters of a text Runlane wrote itself; `body` keeps the German words. */
    code: text(),
    params: text({ mode: 'json' }).$type<Record<string, unknown>>(),
  },
  (t) => [index('card_comments_card').on(t.card_id)],
);
