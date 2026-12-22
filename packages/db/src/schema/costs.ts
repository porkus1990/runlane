import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { PriceVersionInput } from '@werkbank/shared';
import { baseColumns } from './common.ts';

export const priceVersions = sqliteTable(
  'price_versions',
  {
    ...baseColumns(),
    provider: text().notNull(),
    model: text().notNull(),
    units_per_rate: integer().notNull(),
    input_rate_micros: integer().notNull(),
    output_rate_micros: integer().notNull(),
    tool_rate_micros: integer().notNull(),
    minimum_micros: integer().notNull(),
    valid_from: text().notNull(),
    valid_until: text(),
    currency: text({ enum: ['USD', 'EUR'] }).notNull(),
    source_price: text({ mode: 'json' }).$type<PriceVersionInput>().notNull(),
  },
  (t) => [uniqueIndex('prices_provider_model_validity').on(t.provider, t.model, t.valid_from)],
);

export const budgetHolds = sqliteTable(
  'budget_holds',
  {
    ...baseColumns(),
    // Billing evidence survives removal of the task, run or project.
    project_id: text().notNull(),
    run_id: text().notNull(),
    attempt_id: text().notNull(),
    price_version_id: text()
      .notNull()
      .references(() => priceVersions.id),
    ceiling_micros: integer().notNull(),
    charged_micros: integer().notNull().default(0),
    state: text({ enum: ['held', 'issued', 'uncertain', 'final', 'void'] }).notNull(),
    expires_at: text().notNull(),
  },
  (t) => [
    uniqueIndex('holds_attempt').on(t.attempt_id),
    index('holds_project').on(t.project_id, t.id),
    index('holds_state_expiry').on(t.state, t.expires_at),
  ],
);

export const costEntries = sqliteTable(
  'cost_entries',
  {
    ...baseColumns(),
    hold_id: text()
      .notNull()
      .references(() => budgetHolds.id),
    event_id: text().notNull(),
    kind: text({ enum: ['usage', 'final', 'void'] }).notNull(),
    amount_micros: integer().notNull(),
    total_micros: integer().notNull(),
    occurred_at: text().notNull(),
  },
  (t) => [
    uniqueIndex('cost_entries_event').on(t.hold_id, t.event_id),
    index('cost_entries_occurred').on(t.occurred_at),
  ],
);

export const costIncidents = sqliteTable(
  'cost_incidents',
  {
    ...baseColumns(),
    provider: text().notNull(),
    hold_id: text()
      .notNull()
      .references(() => budgetHolds.id),
    event_id: text().notNull(),
    kind: text({ enum: ['overrun', 'conflicting_receipt'] }).notNull(),
  },
  (t) => [
    index('cost_incidents_provider').on(t.provider),
    uniqueIndex('cost_incidents_event').on(t.hold_id, t.event_id, t.kind),
  ],
);
