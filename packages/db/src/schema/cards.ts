import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import {
  CARD_KINDS,
  CARD_PRIORITIES,
  type AgentConfig,
  type ExternalRef,
  type JsonRecord,
  type PullRequestState,
  type Schedule,
} from '@werkbank/shared';
import { columns } from './columns.ts';
import { baseColumns } from './common.ts';
import { projects } from './projects.ts';

export const cards = sqliteTable(
  'cards',
  {
    ...baseColumns(),
    project_id: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // No cascade: a column that still holds cards cannot be deleted.
    column_id: text()
      .notNull()
      .references(() => columns.id),
    number: integer().notNull(),
    title: text().notNull(),
    body: text().notNull().default(''),
    kind: text({ enum: CARD_KINDS }).notNull().default('code'),
    custom_kind: text(),
    fields: text({ mode: 'json' }).$type<JsonRecord>().notNull().default({}),
    priority: text({ enum: CARD_PRIORITIES }).notNull().default('mittel'),
    labels: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
    assignee: text(),
    agent_config: text({ mode: 'json' }).$type<AgentConfig>().notNull().default({}),
    acceptance: text().notNull().default(''),
    depends_on: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
    schedule: text({ mode: 'json' }).$type<Schedule>(),
    due_at: text(),
    sort: text().notNull(),
    external_ref: text({ mode: 'json' }).$type<ExternalRef>(),
    branch: text(),
    pr: text({ mode: 'json' }).$type<PullRequestState>(),
    archived: integer({ mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    uniqueIndex('cards_project_number').on(t.project_id, t.number),
    index('cards_column').on(t.column_id, t.sort),
  ],
);
