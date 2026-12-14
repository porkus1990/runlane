import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import { RUN_STATUSES, type RunResult, type RunUsage } from '@werkbank/shared';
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
    parent_run_id: text().references((): AnySQLiteColumn => runs.id, { onDelete: 'set null' }),
  },
  (t) => [
    uniqueIndex('runs_card_attempt').on(t.card_id, t.attempt),
    index('runs_status').on(t.status),
  ],
);
