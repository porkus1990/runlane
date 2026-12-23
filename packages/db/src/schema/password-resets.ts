import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';
import { users } from './users.ts';

/** One-time password reset links. Only the SHA-256 hash of the token is stored. */
export const passwordResets = sqliteTable(
  'password_resets',
  {
    ...baseColumns(),
    user_id: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token_hash: text().notNull().unique(),
    expires_at: text().notNull(),
    used_at: text(),
  },
  (t) => [index('password_resets_user_id_idx').on(t.user_id)],
);
