import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { JsonRecord } from '@werkbank/shared';
import { baseColumns } from './common.ts';
import { runs } from './runs.ts';

export const jobs = sqliteTable(
  'jobs',
  {
    ...baseColumns(),
    type: text().notNull(),
    payload: text({ mode: 'json' }).$type<JsonRecord>().notNull().default({}),
    run_at: text().notNull(),
    lease_until: text(),
    attempts: integer().notNull().default(0),
    last_error: text(),
    run_id: text().references(() => runs.id, { onDelete: 'cascade' }),
  },
  (t) => [index('jobs_due').on(t.run_at, t.lease_until)],
);
