import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { PLUGIN_SOURCES, type JsonRecord } from '@werkbank/shared';
import { baseColumns } from './common.ts';

export const plugins = sqliteTable('plugins', {
  ...baseColumns(),
  plugin_id: text().notNull().unique(),
  version: text().notNull(),
  source: text({ enum: PLUGIN_SOURCES }).notNull(),
  location: text(),
  enabled: integer({ mode: 'boolean' }).notNull().default(false),
  config: text({ mode: 'json' }).$type<JsonRecord>().notNull().default({}),
  granted_permissions: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
});
