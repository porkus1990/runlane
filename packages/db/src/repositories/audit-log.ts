import { and, asc, desc, eq, gt, gte, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { auditLog } from '../schema/audit-log.ts';
import { crud } from './crud.ts';

export interface AuditSearch {
  actor?: string;
  /** Matches actions that start with this text. */
  action?: string;
  /** Inclusive lower bound (ISO time). */
  from?: string;
  /** Exclusive upper bound (ISO time). */
  to?: string;
  /** Position of the last entry of the previous page. */
  after?: { created_at: string; id: string };
  limit: number;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => '\\' + c);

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
    /** Newest first, filtered, keyset-paged by (created_at, id); `limit` rows. */
    search: (q: AuditSearch) =>
      db
        .select()
        .from(auditLog)
        .where(
          and(
            q.actor ? eq(auditLog.actor, q.actor) : undefined,
            q.action
              ? sql`${auditLog.action} LIKE ${escapeLike(q.action) + '%'} ESCAPE '\\'`
              : undefined,
            q.from ? gte(auditLog.created_at, q.from) : undefined,
            q.to ? lt(auditLog.created_at, q.to) : undefined,
            q.after
              ? or(
                  lt(auditLog.created_at, q.after.created_at),
                  and(eq(auditLog.created_at, q.after.created_at), lt(auditLog.id, q.after.id)),
                )
              : undefined,
          ),
        )
        .orderBy(desc(auditLog.created_at), desc(auditLog.id))
        .limit(q.limit)
        .all(),
  };
}
