import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { APPROVAL_KINDS, APPROVAL_STATUSES, type JsonRecord } from '@werkbank/shared';
import { cards } from './cards.ts';
import { baseColumns } from './common.ts';
import { runs } from './runs.ts';

export const approvals = sqliteTable(
  'approvals',
  {
    ...baseColumns(),
    run_id: text()
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    card_id: text()
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    kind: text({ enum: APPROVAL_KINDS }).notNull(),
    request: text({ mode: 'json' }).$type<JsonRecord>().notNull(),
    status: text({ enum: APPROVAL_STATUSES }).notNull().default('pending'),
    decided_by: text(),
    decided_at: text(),
    note: text(),
    expires_at: text(),
  },
  (t) => [index('approvals_status').on(t.status)],
);
