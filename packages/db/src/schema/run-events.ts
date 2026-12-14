import { integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { RUN_EVENT_TYPES, type JsonRecord } from '@werkbank/shared';
import { baseColumns } from './common.ts';
import { runs } from './runs.ts';

export const runEvents = sqliteTable(
  'run_events',
  {
    ...baseColumns(),
    run_id: text()
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    seq: integer().notNull(),
    type: text({ enum: RUN_EVENT_TYPES }).notNull(),
    payload: text({ mode: 'json' }).$type<JsonRecord>().notNull(),
  },
  (t) => [uniqueIndex('run_events_run_seq').on(t.run_id, t.seq)],
);
