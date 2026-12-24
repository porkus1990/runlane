import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { RUN_MESSAGE_MODES, RUN_MESSAGE_STATES, type Actor } from '@runlane/shared';
import { baseColumns } from './common.ts';
import { runs } from './runs.ts';

export const runMessages = sqliteTable(
  'run_messages',
  {
    ...baseColumns(),
    run_id: text()
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    author: text().$type<Actor>().notNull(),
    body: text().notNull(),
    mode: text({ enum: RUN_MESSAGE_MODES }).notNull(),
    state: text({ enum: RUN_MESSAGE_STATES }).notNull().default('pending'),
    reason: text(),
    used_run_id: text().references(() => runs.id, { onDelete: 'set null' }),
  },
  (t) => [
    index('run_messages_run_state').on(t.run_id, t.state),
    index('run_messages_used_run').on(t.used_run_id),
  ],
);
