import { and, asc, eq, gt } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { syncBoards } from '../schema/sync.ts';
import { crud } from './crud.ts';

export type SyncBoardRow = typeof syncBoards.$inferSelect;

export interface DiscoveredBoard {
  external_board_id: string;
  name: string;
}

export function syncBoardRepository(db: Db) {
  const base = crud(db, syncBoards);
  return {
    ...base,
    listBySource: (sourceId: string, state?: SyncBoardRow['state']) =>
      base.list(
        state
          ? and(eq(syncBoards.source_id, sourceId), eq(syncBoards.state, state))
          : eq(syncBoards.source_id, sourceId),
        syncBoards.name,
        syncBoards.id,
      ),
    /** Keyset page (by id) of a source's boards, optionally of one state. */
    pageBySource: (
      sourceId: string,
      options: { state?: SyncBoardRow['state']; after: string | null; limit: number },
    ): SyncBoardRow[] =>
      db
        .select()
        .from(syncBoards)
        .where(
          and(
            eq(syncBoards.source_id, sourceId),
            options.state ? eq(syncBoards.state, options.state) : undefined,
            options.after === null ? undefined : gt(syncBoards.id, options.after),
          ),
        )
        .orderBy(asc(syncBoards.id))
        .limit(options.limit)
        .all(),
    findByExternal: (sourceId: string, externalBoardId: string) =>
      base.findOne(
        and(eq(syncBoards.source_id, sourceId), eq(syncBoards.external_board_id, externalBoardId)),
      ),
    /**
     * Board discovery: inserts a board with `newState`, or only refreshes name and `last_seen_at`
     * of a known one (its state, set by a person, is never changed here). `created` tells the caller
     * which boards are new (proposal, audit, auto creation).
     */
    upsertDiscovered(
      sourceId: string,
      board: DiscoveredBoard,
      now: string,
      newState: SyncBoardRow['state'],
    ): { row: SyncBoardRow; created: boolean } {
      const existing = db
        .select()
        .from(syncBoards)
        .where(
          and(
            eq(syncBoards.source_id, sourceId),
            eq(syncBoards.external_board_id, board.external_board_id),
          ),
        )
        .get();
      if (!existing) {
        const row = db
          .insert(syncBoards)
          .values({
            source_id: sourceId,
            external_board_id: board.external_board_id,
            name: board.name,
            last_seen_at: now,
            state: newState,
          })
          .returning()
          .get();
        return { row, created: true };
      }
      const row = db
        .update(syncBoards)
        .set({ name: board.name, last_seen_at: now })
        .where(eq(syncBoards.id, existing.id))
        .returning()
        .get();
      return { row, created: false };
    },
    setState: (id: string, state: SyncBoardRow['state']) => base.update(id, { state }),
  };
}
