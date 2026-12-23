import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { syncRuns, type SYNC_RUN_KINDS, type SyncRunCounts } from '../schema/sync.ts';
import { crud } from './crud.ts';

export type SyncRunRow = typeof syncRuns.$inferSelect;
export type SyncRunKind = (typeof SYNC_RUN_KINDS)[number];

export function syncRunRepository(db: Db) {
  const base = crud(db, syncRuns);
  return {
    ...base,
    start: (
      values: { source_id: string; link_id?: string | null; kind: SyncRunKind },
      now: string,
    ) => base.create({ ...values, link_id: values.link_id ?? null, started_at: now }),
    /** Closes a run once; a second call (or a crash recovery after it) changes nothing. */
    finish(
      id: string,
      outcome: {
        status: 'succeeded' | 'failed';
        counts: SyncRunCounts;
        error_code?: string | null;
      },
      now: string,
    ): boolean {
      const result = db
        .update(syncRuns)
        .set({
          status: outcome.status,
          counts: outcome.counts,
          error_code: outcome.error_code ?? null,
          finished_at: now,
          updated_at: now,
        })
        .where(and(eq(syncRuns.id, id), eq(syncRuns.status, 'running')))
        .run() as { changes: number };
      return result.changes > 0;
    },
    /** Newest runs of a link, newest first. */
    latestByLink: (linkId: string, limit: number): SyncRunRow[] =>
      db
        .select()
        .from(syncRuns)
        .where(eq(syncRuns.link_id, linkId))
        .orderBy(desc(syncRuns.started_at), desc(syncRuns.id))
        .limit(limit)
        .all(),
    /** Keyset page of a link's runs, newest first; `before` is the id of the last row of the previous page. */
    pageByLink: (linkId: string, before: string | null, limit: number): SyncRunRow[] =>
      db
        .select()
        .from(syncRuns)
        .where(
          before === null
            ? eq(syncRuns.link_id, linkId)
            : and(eq(syncRuns.link_id, linkId), lt(syncRuns.id, before)),
        )
        .orderBy(desc(syncRuns.id))
        .limit(limit)
        .all(),
    latestBySource: (sourceId: string, limit: number): SyncRunRow[] =>
      db
        .select()
        .from(syncRuns)
        .where(eq(syncRuns.source_id, sourceId))
        .orderBy(desc(syncRuns.started_at), desc(syncRuns.id))
        .limit(limit)
        .all(),
    /** Runs still marked `running` (crash recovery after a restart). */
    listRunning: (): SyncRunRow[] => base.list(eq(syncRuns.status, 'running')),
    /** Closes runs left `running` by a crash as failed; returns how many. */
    failRunning(code: string, now: string): number {
      const result = db
        .update(syncRuns)
        .set({ status: 'failed', error_code: code, finished_at: now, updated_at: now })
        .where(eq(syncRuns.status, 'running'))
        .run() as { changes: number };
      return result.changes;
    },
    /** Retention (HD-1): finished runs started before `before`; running ones stay. */
    countExpired: (before: string): number =>
      db
        .select({ n: sql<number>`count(*)` })
        .from(syncRuns)
        .where(
          and(
            inArray(syncRuns.status, ['succeeded', 'failed']),
            sql`${syncRuns.started_at} < ${before}`,
          ),
        )
        .get()?.n ?? 0,
    deleteExpired(before: string, limit: number): number {
      const result = db.run(
        sql`DELETE FROM sync_runs WHERE id IN (SELECT id FROM sync_runs WHERE status IN ('succeeded','failed') AND started_at < ${before} LIMIT ${limit})`,
      ) as { changes: number };
      return result.changes;
    },
  };
}
