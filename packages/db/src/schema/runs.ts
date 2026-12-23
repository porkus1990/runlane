import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import { RUN_STATUSES, type RunResult, type RunUsage } from '@runlane/shared';
import { cards } from './cards.ts';
import { baseColumns } from './common.ts';
import { runners } from './runners.ts';

export const runs = sqliteTable(
  'runs',
  {
    ...baseColumns(),
    card_id: text()
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    attempt: integer().notNull(),
    status: text({ enum: RUN_STATUSES }).notNull().default('queued'),
    runner_id: text().references(() => runners.id, { onDelete: 'set null' }),
    executor: text().notNull(),
    model: text(),
    prompt: text().notNull(),
    workdir: text(),
    branch: text(),
    started_at: text(),
    finished_at: text(),
    exit_reason: text(),
    usage: text({ mode: 'json' }).$type<RunUsage>(),
    result: text({ mode: 'json' }).$type<RunResult>(),
    session_ref: text(),
    /** Fencing token (HL-2): +1 per assignment and when the server gives the run up. */
    epoch: integer().notNull().default(0),
    /** Earliest time (ISO) the queue may assign the run: backoff of an automatic retry (HL-7). */
    not_before: text(),
    parent_run_id: text().references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
  },
  (t) => [
    uniqueIndex('runs_card_attempt').on(t.card_id, t.attempt),
    index('runs_status').on(t.status),
    // Queue lookup of `claim` (HL-6): only waiting runs are in the index.
    index('runs_queue')
      .on(t.created_at, t.id, t.not_before, t.card_id)
      .where(sql`${t.status} = 'queued'`),
  ],
);
