import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { syncItems } from '../schema/sync.ts';
import { crud } from './crud.ts';

export type SyncItemRow = typeof syncItems.$inferSelect;

export interface ItemUpsert {
  link_id: string;
  external_id: string;
  card_id?: string | null;
  external_version?: string | null;
  local_version?: string | null;
  base_hashes?: Record<string, string>;
  now: string;
}

/** `unchanged`: the external version equals the stored one and nothing else was passed to store. */
export type ItemUpsertOutcome = 'created' | 'updated' | 'unchanged';

export function syncItemRepository(db: Db) {
  const base = crud(db, syncItems);
  const byExternal = (linkId: string, externalId: string) =>
    and(eq(syncItems.link_id, linkId), eq(syncItems.external_id, externalId));
  return {
    ...base,
    findByExternal: (linkId: string, externalId: string) =>
      base.findOne(byExternal(linkId, externalId)),
    findByCard: (linkId: string, cardId: string) =>
      base.findOne(and(eq(syncItems.link_id, linkId), eq(syncItems.card_id, cardId))),
    /** Every item of a card, over all links (a card may come from several boards of one project). */
    listByCard: (cardId: string) => base.list(eq(syncItems.card_id, cardId)),
    /**
     * Open hints and not reported fields per card of a project, in one query: marks `u:` of the items and outbox rows
     * that were refused or failed to arrive.
     */
    attentionByProject(projectId: string): { card_id: string; hints: number; unsent: number }[] {
      return db.all(sql`
        WITH linked AS (
          SELECT i.id, i.card_id, i.base_hashes FROM sync_items i
          JOIN sync_links l ON l.id = i.link_id
          JOIN cards c ON c.id = i.card_id AND c.archived = 0
          WHERE l.project_id = ${projectId}
        )
        SELECT card_id, sum(kind = 'h') AS hints, sum(kind = 'u') AS unsent FROM (
          SELECT linked.card_id, 'h' AS kind, s.id AS entry FROM linked
            JOIN sync_conflicts s ON s.item_id = linked.id AND s.state = 'open'
          UNION
          SELECT linked.card_id, 'u', linked.id || ':' || substr(j.key, 3) FROM linked,
            json_each(linked.base_hashes) j WHERE substr(j.key, 1, 2) = 'u:'
          UNION
          SELECT linked.card_id, 'u', linked.id || ':' || t.value FROM linked
            JOIN sync_outbox o ON o.item_id = linked.id
              AND (o.state IN ('rejected', 'dead') OR o.attempts > 0),
            json_each(o.targets) t
        ) GROUP BY card_id ORDER BY card_id
      `) as { card_id: string; hints: number; unsent: number }[];
    },
    listByLink: (linkId: string) => base.list(eq(syncItems.link_id, linkId), syncItems.external_id),
    /** Items of a link for the given external IDs, in one query (page of a pull). */
    listByExternalIds(linkId: string, externalIds: string[]): SyncItemRow[] {
      if (externalIds.length === 0) return [];
      return db
        .select()
        .from(syncItems)
        .where(and(eq(syncItems.link_id, linkId), inArray(syncItems.external_id, externalIds)))
        .all();
    },
    /**
     * Comments written by people on the cards of a link since the item was linked (the candidates for pushing a
     * comment to the external system). One query for the whole link.
     */
    listUserComments(linkId: string): { item_id: string; comment_id: string; body: string }[] {
      return db.all(
        sql`SELECT i.id AS item_id, c.id AS comment_id, c.body AS body
            FROM sync_items i
            JOIN card_comments c ON c.card_id = i.card_id
            WHERE i.link_id = ${linkId} AND c.kind = 'comment' AND c.author LIKE 'user:%'
              AND c.created_at >= i.created_at
            ORDER BY c.rowid`,
      ) as { item_id: string; comment_id: string; body: string }[];
    },
    countByLink: (linkId: string): number =>
      db
        .select({ n: sql<number>`count(*)` })
        .from(syncItems)
        .where(eq(syncItems.link_id, linkId))
        .get()?.n ?? 0,
    /**
     * Creates the item or updates it. If the item exists, the external version equals the passed
     * one and no other value changes (card, local version, hashes), nothing is written
     * (`unchanged`), so a repeated pull of an unchanged item stays free of writes.
     */
    upsert(input: ItemUpsert): { row: SyncItemRow; outcome: ItemUpsertOutcome } {
      const existing = db
        .select()
        .from(syncItems)
        .where(byExternal(input.link_id, input.external_id))
        .get();
      if (!existing) {
        const row = db
          .insert(syncItems)
          .values({
            link_id: input.link_id,
            external_id: input.external_id,
            card_id: input.card_id ?? null,
            external_version: input.external_version ?? null,
            local_version: input.local_version ?? null,
            base_hashes: input.base_hashes ?? {},
            last_synced_at: input.now,
          })
          .returning()
          .get();
        return { row, outcome: 'created' };
      }
      const next = {
        card_id: input.card_id === undefined ? existing.card_id : input.card_id,
        external_version:
          input.external_version === undefined ? existing.external_version : input.external_version,
        local_version:
          input.local_version === undefined ? existing.local_version : input.local_version,
        base_hashes: input.base_hashes ?? existing.base_hashes,
      };
      const same =
        next.card_id === existing.card_id &&
        next.external_version === existing.external_version &&
        next.local_version === existing.local_version &&
        JSON.stringify(next.base_hashes) === JSON.stringify(existing.base_hashes);
      if (same) return { row: existing, outcome: 'unchanged' };
      const row = db
        .update(syncItems)
        .set({ ...next, last_synced_at: input.now })
        .where(eq(syncItems.id, existing.id))
        .returning()
        .get();
      return { row, outcome: 'updated' };
    },
    deleteByExternal: (linkId: string, externalId: string): boolean =>
      db.delete(syncItems).where(byExternal(linkId, externalId)).returning().all().length > 0,
  };
}
