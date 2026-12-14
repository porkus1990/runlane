import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { GIT_PROVIDERS } from '@werkbank/shared';
import { baseColumns } from './common.ts';
import { connections } from './connections.ts';
import { projects } from './projects.ts';

export const projectRepos = sqliteTable(
  'project_repos',
  {
    ...baseColumns(),
    project_id: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    connection_id: text().references(() => connections.id, { onDelete: 'set null' }),
    provider: text({ enum: GIT_PROVIDERS }).notNull(),
    owner: text().notNull(),
    name: text().notNull(),
    default_branch: text().notNull().default('main'),
    local_path: text(),
    runner_paths: text({ mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
    primary: integer({ mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('project_repos_project').on(t.project_id)],
);
