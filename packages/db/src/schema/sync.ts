import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import {
  SYNC_BOARD_STATES,
  SYNC_CONFLICT_RULES,
  SYNC_CONFLICT_STATES,
  SYNC_DIRECTIONS,
  SYNC_NEW_BOARD_BEHAVIORS,
  SYNC_STATUSES,
  type JsonRecord,
  type SyncMapping,
} from '@runlane/shared';
import { cards } from './cards.ts';
import { baseColumns } from './common.ts';
import { connections } from './connections.ts';
import { projects } from './projects.ts';

/**
 * Tables of the generic sync (SY-2). Privacy rule: no foreign content is
 * stored here beyond what the mapping needs. Titles and texts of external items stay in the card;
 * items and conflicts only hold IDs, versions and hashes; runs hold counters and codes.
 */

export const SYNC_RUN_KINDS = ['pull', 'push', 'discover'] as const;
export const SYNC_OUTBOX_OPS = ['update', 'delete'] as const;
/** `pending` is retried; `dead` ran out of attempts (dead letter); `rejected` was refused for good (no retry). */
export const SYNC_OUTBOX_STATES = ['pending', 'dead', 'rejected'] as const;
export const SYNC_RUN_STATUSES = ['running', 'succeeded', 'failed'] as const;
/** How a conflict was settled: which side won, or a manual decision of a person. */
export const SYNC_RESOLUTIONS = ['external', 'local', 'manual'] as const;
/** Counters of one run, keyed by outcome (`created`, `updated`, `unchanged`, `conflicts`, ...). */
export type SyncRunCounts = Record<string, number>;

export const syncSources = sqliteTable(
  'sync_sources',
  {
    ...baseColumns(),
    connector: text().notNull(),
    name: text().notNull(),
    /** Non-secret connector configuration; credentials live in the connection. */
    config: text({ mode: 'json' }).$type<JsonRecord>().notNull().default({}),
    // Deleting a connection must not delete the source (and its cards' links): it just pauses.
    connection_id: text().references(() => connections.id, { onDelete: 'set null' }),
    /** Schedule expression (same format as card schedules); `null` = manual only. */
    schedule: text(),
    new_boards: text({ enum: SYNC_NEW_BOARD_BEHAVIORS }).notNull().default('propose'),
    status: text({ enum: SYNC_STATUSES }).notNull().default('active'),
    last_run_at: text(),
    /** When the next discovery/pull of the source is due; `null` = not scheduled. */
    next_run_at: text(),
    last_error_code: text(),
    /** Opaque cursor of the board discovery. */
    discovery_cursor: text(),
  },
  (t) => [
    index('sync_sources_due').on(t.status, t.next_run_at),
    index('sync_sources_connection').on(t.connection_id),
  ],
);

export const syncBoards = sqliteTable(
  'sync_boards',
  {
    ...baseColumns(),
    source_id: text()
      .notNull()
      .references(() => syncSources.id, { onDelete: 'cascade' }),
    external_board_id: text().notNull(),
    name: text().notNull(),
    last_seen_at: text().notNull(),
    state: text({ enum: SYNC_BOARD_STATES }).notNull().default('proposed'),
  },
  (t) => [
    uniqueIndex('sync_boards_source_external').on(t.source_id, t.external_board_id),
    index('sync_boards_source_state').on(t.source_id, t.state),
  ],
);

export const syncLinks = sqliteTable(
  'sync_links',
  {
    ...baseColumns(),
    source_id: text()
      .notNull()
      .references(() => syncSources.id, { onDelete: 'cascade' }),
    board_id: text()
      .notNull()
      .references(() => syncBoards.id, { onDelete: 'cascade' }),
    project_id: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    direction: text({ enum: SYNC_DIRECTIONS }).notNull().default('import'),
    mapping: text({ mode: 'json' }).$type<SyncMapping>().notNull(),
    // The SQL default stays as released (no table rebuild); the repository sets the current standard.
    conflict_rule: text({ enum: SYNC_CONFLICT_RULES }).notNull().default('manual'),
    status: text({ enum: SYNC_STATUSES }).notNull().default('active'),
    /** Opaque pull cursor of the connector. */
    cursor: text(),
    last_run_at: text(),
    next_run_at: text(),
    last_error_code: text(),
  },
  (t) => [
    uniqueIndex('sync_links_board_project').on(t.board_id, t.project_id),
    index('sync_links_project').on(t.project_id),
    index('sync_links_source').on(t.source_id),
    index('sync_links_due').on(t.status, t.next_run_at),
  ],
);

export const syncItems = sqliteTable(
  'sync_items',
  {
    ...baseColumns(),
    link_id: text()
      .notNull()
      .references(() => syncLinks.id, { onDelete: 'cascade' }),
    external_id: text().notNull(),
    // The mapping dies with the card; the external item is then simply imported again if needed.
    card_id: text().references(() => cards.id, { onDelete: 'cascade' }),
    /** Version or ETag of the external item at the last sync. */
    external_version: text(),
    /** `updated_at` of the card at the last sync (detects local edits without reading fields). */
    local_version: text(),
    /** Hash of the last synchronised value per field (base for the three-way comparison). */
    base_hashes: text({ mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
    last_synced_at: text().notNull(),
  },
  (t) => [
    uniqueIndex('sync_items_link_external').on(t.link_id, t.external_id),
    uniqueIndex('sync_items_link_card').on(t.link_id, t.card_id),
    index('sync_items_card').on(t.card_id),
  ],
);

/**
 * Conflicts store hashes of both sides, not the values: the values are read again from the card
 * and the external item when a person decides. That avoids a second copy of foreign text (which
 * would need its own retention and erasure handling) and cannot go stale.
 */
export const syncConflicts = sqliteTable(
  'sync_conflicts',
  {
    ...baseColumns(),
    link_id: text()
      .notNull()
      .references(() => syncLinks.id, { onDelete: 'cascade' }),
    item_id: text()
      .notNull()
      .references(() => syncItems.id, { onDelete: 'cascade' }),
    field: text().notNull(),
    state: text({ enum: SYNC_CONFLICT_STATES }).notNull().default('open'),
    local_hash: text().notNull(),
    external_hash: text().notNull(),
    external_version: text(),
    resolution: text({ enum: SYNC_RESOLUTIONS }),
    resolved_at: text(),
  },
  (t) => [
    index('sync_conflicts_link_state').on(t.link_id, t.state),
    index('sync_conflicts_item').on(t.item_id),
    index('sync_conflicts_resolved').on(t.state, t.resolved_at),
    // At most one open conflict per item and field.
    uniqueIndex('sync_conflicts_open_field')
      .on(t.item_id, t.field)
      .where(sql`${t.state} = 'open'`),
  ],
);

export const syncRuns = sqliteTable(
  'sync_runs',
  {
    ...baseColumns(),
    source_id: text()
      .notNull()
      .references(() => syncSources.id, { onDelete: 'cascade' }),
    /** `null` for source-level runs (board discovery). */
    link_id: text().references(() => syncLinks.id, { onDelete: 'cascade' }),
    kind: text({ enum: SYNC_RUN_KINDS }).notNull(),
    status: text({ enum: SYNC_RUN_STATUSES }).notNull().default('running'),
    started_at: text().notNull(),
    finished_at: text(),
    /** Counters per outcome; numbers only, never content. */
    counts: text({ mode: 'json' }).$type<SyncRunCounts>().notNull().default({}),
    error_code: text(),
  },
  (t) => [
    index('sync_runs_link_started').on(t.link_id, t.started_at),
    index('sync_runs_source_started').on(t.source_id, t.started_at),
    index('sync_runs_started').on(t.started_at),
  ],
);

/**
 * Outgoing changes of a link (SY-3b), at most one open row per item. The row holds no values: which fields are
 * meant, the idempotency key, the attempt count and the next attempt. The values are read from the card when the
 * change is sent, so a queued change never carries a stale or second copy of a text.
 */
export const syncOutbox = sqliteTable(
  'sync_outbox',
  {
    ...baseColumns(),
    link_id: text()
      .notNull()
      .references(() => syncLinks.id, { onDelete: 'cascade' }),
    item_id: text()
      .notNull()
      .references(() => syncItems.id, { onDelete: 'cascade' }),
    op: text({ enum: SYNC_OUTBOX_OPS }).notNull().default('update'),
    /** Targets (`title`, `status`, `custom:x`, ...) that are sent. */
    targets: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
    /** Stable for the same change; a replay of the same key never applies twice at the connector. */
    idempotency_key: text().notNull(),
    state: text({ enum: SYNC_OUTBOX_STATES }).notNull().default('pending'),
    attempts: integer().notNull().default(0),
    next_attempt_at: text(),
    last_error_code: text(),
  },
  (t) => [
    uniqueIndex('sync_outbox_item').on(t.item_id),
    index('sync_outbox_link_state').on(t.link_id, t.state),
  ],
);
