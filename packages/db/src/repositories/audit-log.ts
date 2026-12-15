import { asc, desc, gt, lt } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { auditLog } from '../schema/audit-log.ts';
import { crud } from './crud.ts';

export function auditLogRepository(db: Db) {
  return {
    ...crud(db, auditLog),
    page: (after: string, limit: number) =>
      db
        .select()
        .from(auditLog)
        .where(gt(auditLog.id, after))
        .orderBy(asc(auditLog.id))
        .limit(limit)
        .all(),
    expire: (until: string) =>
      (db.delete(auditLog).where(lt(auditLog.created_at, until)).run() as { changes: number })
        .changes,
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
