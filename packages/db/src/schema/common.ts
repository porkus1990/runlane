import { text } from 'drizzle-orm/sqlite-core';
import { ulid } from 'ulid';

const now = () => new Date().toISOString();

/** `id`, `created_at`, `updated_at` of every table (PLAN 5). */
export const baseColumns = () => ({
  id: text()
    .primaryKey()
    .$defaultFn(() => ulid()),
  created_at: text().notNull().$defaultFn(now),
  updated_at: text().notNull().$defaultFn(now).$onUpdateFn(now),
});
