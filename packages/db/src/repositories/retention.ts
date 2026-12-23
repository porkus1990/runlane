import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../database.ts';

/** Tables the retention framework may prune (fixed names, never user input). */
export const RETENTION_TABLES = [
  'run_events',
  'card_events',
  'runs',
  'audit_log',
  'sessions',
] as const;
export type RetentionTable = (typeof RETENTION_TABLES)[number];

/** Run states that can no longer change. */
const TERMINAL = sql`('succeeded','failed','cancelled','timed_out')`;

/**
 * Runs that may be deleted: finished before `before`, and no open card needs them (the card is
 * archived or sits in a `done` column).
 */
const expiredRuns = (before: string): SQL => sql`
  status IN ${TERMINAL}
  AND COALESCE(finished_at, updated_at) < ${before}
  AND NOT EXISTS (
    SELECT 1 FROM cards c JOIN columns col ON col.id = c.column_id
    WHERE c.id = runs.card_id AND c.archived = 0 AND col.role <> 'done'
  )`;

const predicate: Record<RetentionTable, (before: string) => SQL> = {
  // Events of runs that may still write stay; so do the sequence numbers they continue.
  run_events: (before) =>
    sql`created_at < ${before} AND run_id IN (SELECT id FROM runs WHERE status IN ${TERMINAL})`,
  card_events: (before) => sql`created_at < ${before}`,
  runs: expiredRuns,
  audit_log: (before) => sql`created_at < ${before}`,
  sessions: (before) => sql`expires_at < ${before}`,
};

/** Bounded deletion and counting for the retention framework (HD-1). */
export function retentionRepository(db: Db) {
  const name = (table: RetentionTable) => sql.raw(table);
  return {
    count(table: RetentionTable, before: string): number {
      const row = db.get<{ n: number }>(
        sql`SELECT count(*) AS n FROM ${name(table)} WHERE ${predicate[table](before)}`,
      );
      return row?.n ?? 0;
    },
    /** Deletes at most `limit` rows in one statement (one transaction); returns the number. */
    deleteBatch(table: RetentionTable, before: string, limit: number): number {
      const result = db.run(
        sql`DELETE FROM ${name(table)} WHERE rowid IN (SELECT rowid FROM ${name(table)} WHERE ${predicate[table](before)} LIMIT ${limit})`,
      ) as { changes: number };
      return result.changes;
    },
    /** Events of runs that are about to expire; removed first so the run delete stays small. */
    countEventsOfExpiredRuns(before: string): number {
      const row = db.get<{ n: number }>(
        sql`SELECT count(*) AS n FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE ${expiredRuns(before)})`,
      );
      return row?.n ?? 0;
    },
    deleteEventsOfExpiredRuns(before: string, limit: number): number {
      const result = db.run(
        sql`DELETE FROM run_events WHERE rowid IN (SELECT rowid FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE ${expiredRuns(before)}) LIMIT ${limit})`,
      ) as { changes: number };
      return result.changes;
    },
    /** Next batch of audit rows (oldest first) for the export before deletion. */
    auditBatch(before: string, limit: number) {
      return db.all<{
        id: string;
        created_at: string;
        actor: string;
        action: string;
        target: string | null;
        details: string;
      }>(
        sql`SELECT id, created_at, actor, action, target, details FROM audit_log WHERE created_at < ${before} ORDER BY created_at, id LIMIT ${limit}`,
      );
    },
    deleteAuditIds(ids: string[]): number {
      if (ids.length === 0) return 0;
      const result = db.run(
        sql`DELETE FROM audit_log WHERE id IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      ) as { changes: number };
      return result.changes;
    },
    countRows: (table: 'run_events'): number =>
      db.get<{ n: number }>(sql`SELECT count(*) AS n FROM ${sql.raw(table)}`)?.n ?? 0,
  };
}
