import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';

export const DELIVERY_CHANNELS = ['push', 'ntfy', 'email'] as const;
export const DELIVERY_EVENT_KINDS = [
  'approval',
  'expiring',
  'question',
  'done',
  'failed',
  'alert',
] as const;
export const DELIVERY_STATUSES = ['pending', 'sent', 'failed', 'dead'] as const;

/**
 * Delivery log of notifications (HA-4). One row per event and channel. It holds only fixed enum
 * values, an error code and reference IDs: never message text, addresses, topics or tokens; the
 * message is rebuilt from the references when a delivery is retried.
 * `failed` = permanent error (no retry), `dead` = retries used up.
 */
export const notificationDeliveries = sqliteTable(
  'notification_deliveries',
  {
    ...baseColumns(),
    channel: text({ enum: DELIVERY_CHANNELS }).notNull(),
    event_kind: text({ enum: DELIVERY_EVENT_KINDS }).notNull(),
    status: text({ enum: DELIVERY_STATUSES }).notNull().default('pending'),
    attempts: integer().notNull().default(0),
    /** When the next attempt is due; `null` once the row is final. */
    next_attempt_at: text(),
    /** Fixed code such as `network` or `http_5xx`; never an error text. */
    last_error_code: text(),
    card_id: text(),
    run_id: text(),
    approval_id: text(),
    /** Receiver of a push message; `null` for the channels of the instance. */
    user_id: text(),
    /** Fixed code of an operator alert (`backup_failed`, ...). */
    alert_code: text(),
  },
  (t) => [
    index('notification_deliveries_user').on(t.user_id),
    index('notification_deliveries_due').on(t.status, t.next_attempt_at),
    index('notification_deliveries_created').on(t.created_at),
    index('notification_deliveries_status_updated').on(t.status, t.updated_at),
  ],
);
