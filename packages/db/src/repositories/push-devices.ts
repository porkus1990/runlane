import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { pushDevices } from '../schema/push-devices.ts';
import { crud } from './crud.ts';

export type PushDeviceRow = typeof pushDevices.$inferSelect;

export function pushDeviceRepository(db: Db) {
  const base = crud(db, pushDevices);
  return {
    ...base,
    /** Oldest registration first. */
    listByUser: (userId: string) =>
      base.list(eq(pushDevices.user_id, userId), asc(pushDevices.created_at), asc(pushDevices.id)),
    byEndpoint: (endpoint: string) => base.findOne(eq(pushDevices.endpoint, endpoint)),
    /** Accounts with at least one device. */
    userIds: (): string[] =>
      db
        .selectDistinct({ id: pushDevices.user_id })
        .from(pushDevices)
        .all()
        .map((row) => row.id),
    deleteOfUser(userId: string, ids: string[]): void {
      if (ids.length === 0) return;
      db.delete(pushDevices)
        .where(and(eq(pushDevices.user_id, userId), inArray(pushDevices.id, ids)))
        .run();
    },
  };
}
