import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';
import { users } from './users.ts';

/** A browser that receives Web Push for one account. */
export const pushDevices = sqliteTable(
  'push_devices',
  {
    ...baseColumns(),
    user_id: text()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** A browser has one subscription; the account that registered it last owns it. */
    endpoint: text().notNull().unique(),
    p256dh: text().notNull(),
    auth: text().notNull(),
    label: text().notNull(),
  },
  (t) => [index('push_devices_user').on(t.user_id)],
);
