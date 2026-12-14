import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { COLUMN_ROLES, type ColumnTrigger } from '@werkbank/shared';
import { baseColumns } from './common.ts';
import { projects } from './projects.ts';

export const columns = sqliteTable(
  'columns',
  {
    ...baseColumns(),
    project_id: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    sort: text().notNull(),
    role: text({ enum: COLUMN_ROLES }).notNull(),
    wip_limit: integer(),
    trigger: text({ mode: 'json' }).$type<ColumnTrigger>(),
    collapsed: integer({ mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('columns_project').on(t.project_id, t.sort)],
);
