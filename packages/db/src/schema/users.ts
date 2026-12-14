import { sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { USER_ROLES } from '@werkbank/shared';
import { baseColumns } from './common.ts';

export const users = sqliteTable('users', {
  ...baseColumns(),
  email: text().notNull().unique(),
  name: text().notNull(),
  password_hash: text().notNull(),
  role: text({ enum: USER_ROLES }).notNull(),
  passkeys: text({ mode: 'json' }).$type<Record<string, unknown>[]>().notNull().default([]),
});
