import { and, asc, desc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { jobs } from '../schema/jobs.ts';
import { crud } from './crud.ts';

export function jobRepository(db: Db) {
  const base = crud(db, jobs);
  return {
    ...base,
    listByType: (type: string) => base.list(eq(jobs.type, type), asc(jobs.run_at), asc(jobs.id)),
    recentByType: (type: string, limit: number) =>
      db
        .select()
        .from(jobs)
        .where(eq(jobs.type, type))
        .orderBy(desc(jobs.created_at), desc(jobs.id))
        .limit(limit)
        .all(),
    webhookDue: (type: string, now: string, limit: number) =>
      db
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.type, type),
            lte(jobs.run_at, now),
            or(isNull(jobs.lease_until), lte(jobs.lease_until, now)),
            inArray(sql`json_extract(${jobs.payload}, '$.state')`, ['queued', 'sending']),
          ),
        )
        .orderBy(asc(jobs.run_at), asc(jobs.id))
        .limit(limit)
        .all(),
    pruneWebhookHistory: (type: string, before: string) =>
      db
        .delete(jobs)
        .where(
          and(
            eq(jobs.type, type),
            lt(sql`json_extract(${jobs.payload}, '$.finished_at')`, before),
            sql`NOT (json_extract(${jobs.payload}, '$.state') = 'failed' AND ${jobs.attempts} > 0 AND json_extract(${jobs.payload}, '$.binding') IS NULL)`,
          ),
        )
        .run(),
    findByRun: (runId: string) => base.findOne(and(eq(jobs.run_id, runId))),
  };
}
