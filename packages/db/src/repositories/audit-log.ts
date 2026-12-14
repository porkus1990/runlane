import { desc } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { auditLog } from '../schema/audit-log.ts';
import { crud } from './crud.ts';

export function auditLogRepository(db: Db) {
  return {
    ...crud(db, auditLog),
    /** Newest first; ULIDs of one millisecond are not ordered, so sort by time as well. */
    listRecent: (limit: number) =>
      db
        .select()
        .from(auditLog)
        .orderBy(desc(auditLog.created_at), desc(auditLog.id))
        .limit(limit)
        .all(),
  };
}
