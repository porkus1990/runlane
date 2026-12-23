import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { USER_ROLES } from '@runlane/shared';
import { baseColumns } from './common.ts';

export const users = sqliteTable('users', {
  ...baseColumns(),
  email: text().notNull().unique(),
  name: text().notNull(),
  password_hash: text().notNull(),
  role: text({ enum: USER_ROLES }).notNull(),
  /** Set while the owner knows the password; the account may then only change it. */
  must_change_password: integer({ mode: 'boolean' }).notNull().default(false),
  /** Set when the account was anonymised (HD-2): name and email are placeholders, login is impossible. */
  deleted_at: text(),
  passkeys: text({ mode: 'json' }).$type<Record<string, unknown>[]>().notNull().default([]),
});
