import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { ProjectDefaults } from '@werkbank/shared';
import { baseColumns } from './common.ts';

export const projects = sqliteTable('projects', {
  ...baseColumns(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  description: text().notNull().default(''),
  icon: text(),
  color: text(),
  archived: integer({ mode: 'boolean' }).notNull().default(false),
  defaults: text({ mode: 'json' }).$type<ProjectDefaults>().notNull().default({}),
  rules: text().notNull().default(''),
  sort: text().notNull(),
  next_card_number: integer().notNull().default(1),
});
