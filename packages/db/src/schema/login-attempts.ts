import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';

/**
 * Failed-login counters per account and per client address. `key_hash` is a keyed hash, never the
 * e-mail address or the address itself. Rows expire and are purged.
 */
export const loginAttempts = sqliteTable(
  'login_attempts',
  {
    ...baseColumns(),
    key_hash: text().notNull(),
    kind: text({ enum: ['account', 'ip'] }).notNull(),
    window_start: text().notNull(),
    count: integer().notNull().default(0),
    locked_until: text(),
  },
  (t) => [
    uniqueIndex('login_attempts_key_idx').on(t.kind, t.key_hash),
    index('login_attempts_window_idx').on(t.window_start),
  ],
);
