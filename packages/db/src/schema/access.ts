import { sqliteTable, text, unique, integer } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';
import { users } from './users.ts';
import { projects } from './projects.ts';

const userId = () =>
  text()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });
export const memberships = sqliteTable(
  'memberships',
  {
    ...baseColumns(),
    user_id: userId(),
    project_id: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    role: text({ enum: ['viewer', 'developer', 'reviewer', 'lead'] }).notNull(),
  },
  (t) => [unique().on(t.user_id, t.project_id)],
);
export const identities = sqliteTable(
  'identities',
  {
    ...baseColumns(),
    user_id: userId().unique(),
    disabled: integer({ mode: 'boolean' }).notNull().default(false),
    issuer: text(),
    subject: text(),
  },
  (t) => [unique().on(t.issuer, t.subject)],
);
