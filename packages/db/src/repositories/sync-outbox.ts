import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { syncOutbox } from '../schema/sync.ts';
import { crud } from './crud.ts';

export type SyncOutboxRow = typeof syncOutbox.$inferSelect;

export interface OutboxEntry {
  link_id: string;
  item_id: string;
  op: SyncOutboxRow['op'];
  targets: string[];
  idempotency_key: string;
}

/** Outgoing changes of a link (SY-3b). One open row per item. */
export function syncOutboxRepository(db: Db) {
  const base = crud(db, syncOutbox);
  return {
    ...base,
    findByItem: (itemId: string) => base.findOne(eq(syncOutbox.item_id, itemId)),
    listByLink: (linkId: string) => base.list(eq(syncOutbox.link_id, linkId)),
    /** Rows of a link that are due for another attempt. */
    listDue: (linkId: string, now: string): SyncOutboxRow[] =>
      db
        .select()
        .from(syncOutbox)
        .where(and(eq(syncOutbox.link_id, linkId), eq(syncOutbox.state, 'pending')))
        .orderBy(asc(syncOutbox.created_at), asc(syncOutbox.id))
        .all()
        .filter((row) => row.next_attempt_at === null || row.next_attempt_at <= now),
    countByState(state: SyncOutboxRow['state']): number {
      return (
        db
          .select({ n: sql<number>`count(*)` })
          .from(syncOutbox)
          .where(eq(syncOutbox.state, state))
          .get()?.n ?? 0
      );
    },
    /**
     * Stores the change for an item. Same key: the row stays as it is (attempts and state are kept, so a refused
     * or dead change is not sent again). Other key: the row is replaced by a fresh pending one.
     */
    put(entry: OutboxEntry): { row: SyncOutboxRow; replaced: boolean } {
      const existing = db
        .select()
        .from(syncOutbox)
        .where(eq(syncOutbox.item_id, entry.item_id))
        .get();
      if (existing && existing.idempotency_key === entry.idempotency_key) {
        return { row: existing, replaced: false };
      }
      if (existing) db.delete(syncOutbox).where(eq(syncOutbox.id, existing.id)).run();
      return { row: base.create({ ...entry }), replaced: true };
    },
    deleteByItem: (itemId: string): boolean =>
      db.delete(syncOutbox).where(eq(syncOutbox.item_id, itemId)).returning().all().length > 0,
  };
}
