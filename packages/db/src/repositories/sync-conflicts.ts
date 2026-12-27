import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { syncConflicts, type SYNC_RESOLUTIONS } from '../schema/sync.ts';
import { crud } from './crud.ts';

export type SyncConflictRow = typeof syncConflicts.$inferSelect;
export type SyncResolution = (typeof SYNC_RESOLUTIONS)[number];

export interface NewSyncConflict {
  link_id: string;
  item_id: string;
  field: string;
  local_hash: string;
  external_hash: string;
  external_version?: string | null;
}

export function syncConflictRepository(db: Db) {
  const base = crud(db, syncConflicts);
  const open = (linkId: string) =>
    and(eq(syncConflicts.link_id, linkId), eq(syncConflicts.state, 'open'));
  return {
    ...base,
    /**
     * Records a conflict. If the item already has an open conflict for the field, that one is
     * refreshed instead (a repeated run must not pile up duplicates).
     */
    open(values: NewSyncConflict): { row: SyncConflictRow; created: boolean } {
      const existing = db
        .select()
        .from(syncConflicts)
        .where(
          and(
            eq(syncConflicts.item_id, values.item_id),
            eq(syncConflicts.field, values.field),
            eq(syncConflicts.state, 'open'),
          ),
        )
        .get();
      if (!existing) {
        return {
          row: db
            .insert(syncConflicts)
            .values({ ...values, external_version: values.external_version ?? null })
            .returning()
            .get(),
          created: true,
        };
      }
      const row = db
        .update(syncConflicts)
        .set({
          local_hash: values.local_hash,
          external_hash: values.external_hash,
          external_version: values.external_version ?? null,
        })
        .where(eq(syncConflicts.id, existing.id))
        .returning()
        .get();
      return { row, created: false };
    },
    listOpenByLink: (linkId: string): SyncConflictRow[] =>
      db
        .select()
        .from(syncConflicts)
        .where(open(linkId))
        .orderBy(asc(syncConflicts.created_at), asc(syncConflicts.id))
        .all(),
    /** Keyset page (by id) of the open conflicts of several links. */
    pageOpenByLinks: (linkIds: string[], after: string | null, limit: number): SyncConflictRow[] =>
      linkIds.length === 0
        ? []
        : db
            .select()
            .from(syncConflicts)
            .where(
              and(
                inArray(syncConflicts.link_id, linkIds),
                eq(syncConflicts.state, 'open'),
                after === null ? undefined : gt(syncConflicts.id, after),
              ),
            )
            .orderBy(asc(syncConflicts.id))
            .limit(limit)
            .all(),
    listByItem: (itemId: string) => base.list(eq(syncConflicts.item_id, itemId)),
    countOpenByLink: (linkId: string): number =>
      db
        .select({ n: sql<number>`count(*)` })
        .from(syncConflicts)
        .where(open(linkId))
        .get()?.n ?? 0,
    countOpen: (): number =>
      db
        .select({ n: sql<number>`count(*)` })
        .from(syncConflicts)
        .where(eq(syncConflicts.state, 'open'))
        .get()?.n ?? 0,
    /** Remembers the card value a person was shown, so that a later change of it is noticed. */
    shown(id: string, localHash: string): void {
      db.update(syncConflicts)
        .set({ local_hash: localHash })
        .where(and(eq(syncConflicts.id, id), eq(syncConflicts.state, 'open')))
        .run();
    },
    /** Settles an open conflict; returns `false` if it is gone or already resolved. */
    resolve(id: string, resolution: SyncResolution, now: string): boolean {
      const result = db
        .update(syncConflicts)
        .set({ state: 'resolved', resolution, resolved_at: now, updated_at: now })
        .where(and(eq(syncConflicts.id, id), eq(syncConflicts.state, 'open')))
        .run() as { changes: number };
      return result.changes > 0;
    },
    /** Retention (HD-1): resolved conflicts settled before `before`. */
    countExpired: (before: string): number =>
      db
        .select({ n: sql<number>`count(*)` })
        .from(syncConflicts)
        .where(
          and(eq(syncConflicts.state, 'resolved'), sql`${syncConflicts.resolved_at} < ${before}`),
        )
        .get()?.n ?? 0,
    deleteExpired(before: string, limit: number): number {
      const result = db.run(
        sql`DELETE FROM sync_conflicts WHERE id IN (SELECT id FROM sync_conflicts WHERE state = 'resolved' AND resolved_at < ${before} LIMIT ${limit})`,
      ) as { changes: number };
      return result.changes;
    },
    newest: (limit: number): SyncConflictRow[] =>
      db
        .select()
        .from(syncConflicts)
        .orderBy(desc(syncConflicts.created_at), desc(syncConflicts.id))
        .limit(limit)
        .all(),
  };
}
