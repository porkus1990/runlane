import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { AutomationIntent, AutomationPolicy } from '@runlane/shared/automation';
import { baseColumns } from './common.ts';
import { projects } from './projects.ts';
import { cards } from './cards.ts';

export const automationPolicies = sqliteTable('automation_policies', {
  ...baseColumns(),
  project_id: text()
    .notNull()
    .unique()
    .references(() => projects.id, { onDelete: 'cascade' }),
  policy: text({ mode: 'json' }).$type<AutomationPolicy>().notNull(),
  activated_by: text().notNull(),
  activated_at: text().notNull(),
});
// One current mandate per card. Superseded versions remain recorded in card_events.
export const mandates = sqliteTable(
  'work_intents',
  {
    ...baseColumns(),
    project_id: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    card_id: text()
      .notNull()
      .unique()
      .references(() => cards.id, { onDelete: 'cascade' }),
    root_id: text().notNull(),
    owner: text().notNull(),
    policy_hash: text().notNull(),
    scope_hash: text().notNull(),
    origin: text({ enum: ['user', 'source', 'part', 'plan'] }).notNull(),
    intent: text({ mode: 'json' }).$type<AutomationIntent>().notNull(),
    due: text(),
  },
  (t) => [
    index('work_due').on(t.due, t.id),
    index('work_project').on(t.project_id),
    index('work_root').on(t.root_id),
  ],
);
export const workOperations = sqliteTable(
  'work_operations',
  {
    ...baseColumns(),
    card_id: text()
      .notNull()
      .references(() => cards.id, { onDelete: 'cascade' }),
    root_id: text().notNull(),
    operation: text().notNull(),
    fingerprint: text().notNull(),
    reserved: integer().notNull().default(0),
    run_id: text(),
    state: text().notNull(),
  },
  (t) => [
    uniqueIndex('work_operation_key').on(t.operation),
    index('work_spend').on(t.root_id),
    index('work_run').on(t.run_id),
  ],
);
