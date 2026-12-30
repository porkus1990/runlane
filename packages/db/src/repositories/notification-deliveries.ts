import { and, asc, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import type { Db } from '../database.ts';
import {
  notificationDeliveries,
  type DELIVERY_CHANNELS,
  type DELIVERY_EVENT_KINDS,
  type DELIVERY_STATUSES,
} from '../schema/notification-deliveries.ts';

export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];
export type DeliveryEventKind = (typeof DELIVERY_EVENT_KINDS)[number];
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
export type DeliveryRow = typeof notificationDeliveries.$inferSelect;

export interface NewDelivery {
  channel: DeliveryChannel;
  event_kind: DeliveryEventKind;
  next_attempt_at: string;
  card_id?: string | null;
  run_id?: string | null;
  approval_id?: string | null;
  user_id?: string | null;
  alert_code?: string | null;
}

export interface DeliveryOutcome {
  status: DeliveryStatus;
  attempts: number;
  next_attempt_at: string | null;
  last_error_code: string | null;
}

export function notificationDeliveryRepository(db: Db) {
  return {
    create: (values: NewDelivery): DeliveryRow =>
      db.insert(notificationDeliveries).values(values).returning().get(),
    createOnce: (id: string, values: NewDelivery) =>
      db
        .insert(notificationDeliveries)
        .values({ ...values, id })
        .onConflictDoNothing()
        .returning()
        .get(),
    get: (id: string) =>
      db.select().from(notificationDeliveries).where(eq(notificationDeliveries.id, id)).get(),
    delete(id: string): void {
      db.delete(notificationDeliveries).where(eq(notificationDeliveries.id, id)).run();
    },
    deleteForUser(userId: string): void {
      db.delete(notificationDeliveries).where(eq(notificationDeliveries.user_id, userId)).run();
    },
    /** Pending rows whose time has come, oldest first. */
    due: (now: string, limit: number): DeliveryRow[] =>
      db
        .select()
        .from(notificationDeliveries)
        .where(
          and(
            eq(notificationDeliveries.status, 'pending'),
            isNotNull(notificationDeliveries.next_attempt_at),
            lte(notificationDeliveries.next_attempt_at, now),
          ),
        )
        .orderBy(asc(notificationDeliveries.next_attempt_at), asc(notificationDeliveries.id))
        .limit(limit)
        .all(),
    /** Stores the outcome of one attempt; only while the row is still pending (no double write). */
    settle(id: string, outcome: DeliveryOutcome, now: string): boolean {
      const result = db
        .update(notificationDeliveries)
        .set({ ...outcome, updated_at: now })
        .where(and(eq(notificationDeliveries.id, id), eq(notificationDeliveries.status, 'pending')))
        .run() as { changes: number };
      return result.changes > 0;
    },
    /** Puts a final row back into the queue (owner action "retry"). */
    requeue(id: string, now: string): boolean {
      const result = db
        .update(notificationDeliveries)
        .set({
          status: 'pending',
          attempts: 0,
          next_attempt_at: now,
          last_error_code: null,
          updated_at: now,
        })
        .where(
          and(
            eq(notificationDeliveries.id, id),
            inArray(notificationDeliveries.status, ['dead', 'failed']),
          ),
        )
        .run() as { changes: number };
      return result.changes > 0;
    },
    /** Counts per status of rows created since `since`. */
    countsSince(since: string): Record<DeliveryStatus, number> {
      const rows = db
        .select({ status: notificationDeliveries.status, n: sql<number>`count(*)` })
        .from(notificationDeliveries)
        .where(gte(notificationDeliveries.created_at, since))
        .groupBy(notificationDeliveries.status)
        .all();
      const counts = { pending: 0, sent: 0, failed: 0, dead: 0 };
      for (const row of rows) counts[row.status] = row.n;
      return counts;
    },
    /** Newest rows that did not arrive (`failed`, `dead`), for the overview. */
    recentProblems: (limit: number): DeliveryRow[] =>
      db
        .select()
        .from(notificationDeliveries)
        .where(inArray(notificationDeliveries.status, ['failed', 'dead']))
        .orderBy(desc(notificationDeliveries.updated_at), desc(notificationDeliveries.id))
        .limit(limit)
        .all(),
    countProblemsSince(since: string): number {
      const row = db
        .select({ n: sql<number>`count(*)` })
        .from(notificationDeliveries)
        .where(
          and(
            inArray(notificationDeliveries.status, ['failed', 'dead']),
            gte(notificationDeliveries.updated_at, since),
          ),
        )
        .get();
      return row?.n ?? 0;
    },
    /** Retention (HD-1): rows with the given statuses last changed before `before`. */
    countExpired: (statuses: DeliveryStatus[], before: string): number =>
      db
        .select({ n: sql<number>`count(*)` })
        .from(notificationDeliveries)
        .where(
          and(
            inArray(notificationDeliveries.status, statuses),
            sql`${notificationDeliveries.updated_at} < ${before}`,
          ),
        )
        .get()?.n ?? 0,
    deleteExpired(statuses: DeliveryStatus[], before: string, limit: number): number {
      const result = db.run(
        sql`DELETE FROM notification_deliveries WHERE id IN (SELECT id FROM notification_deliveries WHERE status IN (${sql.join(
          statuses.map((s) => sql`${s}`),
          sql`, `,
        )}) AND updated_at < ${before} LIMIT ${limit})`,
      ) as { changes: number };
      return result.changes;
    },
  };
}
