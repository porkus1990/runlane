import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';

export const secrets = sqliteTable('secrets', {
  ...baseColumns(),
  ciphertext: text().notNull(),
  iv: text().notNull(),
  tag: text().notNull(),
  key_version: integer().notNull().default(1),
});
