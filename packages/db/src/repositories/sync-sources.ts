import { and, asc, eq, isNotNull, lte, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { syncSources } from '../schema/sync.ts';
import { crud } from './crud.ts';

export type SyncSourceRow = typeof syncSources.$inferSelect;

export function syncSourceRepository(db: Db) {
  const base = crud(db, syncSources);
  return {
    ...base,
    listByConnector: (connector: string) => base.list(eq(syncSources.connector, connector)),
    /** Active sources whose scheduled run is due, most overdue first. */
    due: (now: string, limit: number): SyncSourceRow[] =>
      db
        .select()
        .from(syncSources)
        .where(
          and(
            eq(syncSources.status, 'active'),
            isNotNull(syncSources.next_run_at),
            lte(syncSources.next_run_at, now),
          ),
        )
        .orderBy(asc(syncSources.next_run_at), asc(syncSources.id))
        .limit(limit)
        .all(),
    /** Stores the outcome of a source-level run (discovery). */
    recordRun(
      id: string,
      values: {
        last_run_at: string;
        next_run_at: string | null;
        last_error_code: string | null;
        discovery_cursor?: string | null;
        status?: SyncSourceRow['status'];
      },
    ): SyncSourceRow | undefined {
      return base.update(id, values);
    },
    countByStatus(): Record<SyncSourceRow['status'], number> {
      const rows = db
        .select({ status: syncSources.status, n: sql<number>`count(*)` })
        .from(syncSources)
        .groupBy(syncSources.status)
        .all();
      const counts = { active: 0, paused: 0, error: 0 };
      for (const row of rows) counts[row.status] = row.n;
      return counts;
    },
  };
}
