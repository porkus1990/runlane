import { eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { notificationPrefs } from '../schema/notification-prefs.ts';
import { crud } from './crud.ts';

export function notificationPrefRepository(db: Db) {
  const base = crud(db, notificationPrefs);
  return {
    ...base,
    findByUser: (userId: string) => base.findOne(eq(notificationPrefs.user_id, userId)),
    set(
      userId: string,
      values: Pick<typeof notificationPrefs.$inferInsert, 'scope' | 'events'>,
    ): void {
      db.insert(notificationPrefs)
        .values({ user_id: userId, ...values })
        .onConflictDoUpdate({
          target: notificationPrefs.user_id,
          set: { ...values, updated_at: new Date().toISOString() },
        })
        .run();
    },
  };
}
