import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { cards } from './cards.ts';
import { baseColumns } from './common.ts';
import { runs } from './runs.ts';

export const attachments = sqliteTable(
  'attachments',
  {
    ...baseColumns(),
    card_id: text().references(() => cards.id, { onDelete: 'cascade' }),
    run_id: text().references(() => runs.id, { onDelete: 'cascade' }),
    filename: text().notNull(),
    mime_type: text().notNull(),
    size: integer().notNull(),
    sha256: text().notNull(),
    path: text().notNull(),
  },
  (t) => [index('attachments_card').on(t.card_id), index('attachments_run').on(t.run_id)],
);
