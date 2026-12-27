import { and, asc, eq, isNotNull, lte } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { syncLinks } from '../schema/sync.ts';
import { crud } from './crud.ts';

export type SyncLinkRow = typeof syncLinks.$inferSelect;

export function syncLinkRepository(db: Db) {
  const base = crud(db, syncLinks);
  return {
    ...base,
    create: (values: typeof syncLinks.$inferInsert): SyncLinkRow =>
      base.create({ ...values, conflict_rule: values.conflict_rule ?? 'runlane_leads' }),
    listBySource: (sourceId: string) => base.list(eq(syncLinks.source_id, sourceId)),
    listByProject: (projectId: string) => base.list(eq(syncLinks.project_id, projectId)),
    listByBoard: (boardId: string) => base.list(eq(syncLinks.board_id, boardId)),
    findByBoardAndProject: (boardId: string, projectId: string) =>
      base.findOne(and(eq(syncLinks.board_id, boardId), eq(syncLinks.project_id, projectId))),
    /** Active links whose scheduled run is due, most overdue first. */
    due: (now: string, limit: number): SyncLinkRow[] =>
      db
        .select()
        .from(syncLinks)
        .where(
          and(
            eq(syncLinks.status, 'active'),
            isNotNull(syncLinks.next_run_at),
            lte(syncLinks.next_run_at, now),
          ),
        )
        .orderBy(asc(syncLinks.next_run_at), asc(syncLinks.id))
        .limit(limit)
        .all(),
    /** Stores cursor and outcome of a finished run in one write. */
    recordRun(
      id: string,
      values: {
        last_run_at: string;
        next_run_at: string | null;
        last_error_code: string | null;
        cursor?: string | null;
        status?: SyncLinkRow['status'];
      },
    ): SyncLinkRow | undefined {
      return base.update(id, values);
    },
  };
}
