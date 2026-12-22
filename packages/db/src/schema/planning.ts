import {
  foreignKey,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type {
  KnowledgeContent,
  PlanDraft,
  PlanHandoffEvidence,
  PlanHandoffInput,
  PlanReference,
  PlanStep,
} from '@werkbank/shared';
import { baseColumns } from './common.ts';
import { cards } from './cards.ts';
import { projects } from './projects.ts';
import { runs } from './runs.ts';
import { runners } from './runners.ts';

export const plans = sqliteTable(
  'plans',
  {
    ...baseColumns(),
    project_id: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    source_card_id: text(),
    current_revision: integer().notNull(),
    state: text({ enum: ['draft', 'approved', 'started'] }).notNull(),
  },
  (table) => [index('plans_project').on(table.project_id)],
);

export const planRevisions = sqliteTable(
  'plan_revisions',
  {
    ...baseColumns(),
    plan_id: text()
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    revision: integer().notNull(),
    draft: text({ mode: 'json' }).$type<Omit<PlanDraft, 'steps' | 'edges'>>().notNull(),
    resolved_refs: text({ mode: 'json' }).$type<PlanReference[]>().notNull(),
    price_version: text({ mode: 'json' }).$type<string[]>().notNull(),
    approval_digest: text(),
    approved_by: text(),
  },
  (table) => [uniqueIndex('plan_revisions_number').on(table.plan_id, table.revision)],
);

export const planSteps = sqliteTable(
  'plan_steps',
  {
    ...baseColumns(),
    revision_id: text()
      .notNull()
      .references(() => planRevisions.id, { onDelete: 'cascade' }),
    key: text().notNull(),
    position: integer().notNull(),
    data: text({ mode: 'json' }).$type<PlanStep>().notNull(),
    // Historical steps survive deletion of generated cards.
    card_id: text()
      .unique()
      .references(() => cards.id, { onDelete: 'set null' }),
  },
  (table) => [uniqueIndex('plan_steps_key').on(table.revision_id, table.key)],
);

export const planEdges = sqliteTable(
  'plan_edges',
  {
    ...baseColumns(),
    revision_id: text()
      .notNull()
      .references(() => planRevisions.id, { onDelete: 'cascade' }),
    predecessor: text().notNull(),
    successor: text().notNull(),
    position: integer().notNull(),
  },
  (table) => [
    uniqueIndex('plan_edges_unique').on(table.revision_id, table.predecessor, table.successor),
    foreignKey({
      columns: [table.revision_id, table.predecessor],
      foreignColumns: [planSteps.revision_id, planSteps.key],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.revision_id, table.successor],
      foreignColumns: [planSteps.revision_id, planSteps.key],
    }).onDelete('cascade'),
  ],
);

export const projectKnowledge = sqliteTable(
  'project_knowledge',
  {
    ...baseColumns(),
    project_id: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    entry_id: text().notNull(),
    version: integer().notNull(),
    content: text({ mode: 'json' }).$type<KnowledgeContent>().notNull(),
    status: text({ enum: ['unverified', 'confirmed', 'archived'] }).notNull(),
    actor: text().notNull(),
  },
  (table) => [
    uniqueIndex('project_knowledge_version').on(table.project_id, table.entry_id, table.version),
  ],
);

export const planningOperations = sqliteTable(
  'planning_operations',
  {
    ...baseColumns(),
    project_id: text()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    actor: text().notNull(),
    operation_id: text().notNull(),
    payload_digest: text().notNull(),
    // The held reference is resolved again under today's access and visibility.
    target_id: text().notNull(),
    version: integer().notNull(),
  },
  (table) => [
    uniqueIndex('planning_operations_key').on(table.project_id, table.actor, table.operation_id),
  ],
);

export const runKnowledge = sqliteTable('run_knowledge', {
  ...baseColumns(),
  run_id: text()
    .notNull()
    .unique()
    .references(() => runs.id, { onDelete: 'cascade' }),
  refs: text({ mode: 'json' }).$type<PlanReference[]>().notNull(),
});

export const planStepAttempts = sqliteTable(
  'plan_step_attempts',
  {
    ...baseColumns(),
    plan_step_id: text()
      .notNull()
      .references(() => planSteps.id, { onDelete: 'cascade' }),
    run_id: text()
      .notNull()
      .unique()
      .references(() => runs.id, { onDelete: 'cascade' }),
    runner_id: text()
      .notNull()
      .references(() => runners.id, { onDelete: 'restrict' }),
    attempt_no: integer().notNull(),
    requested_by: text().notNull(),
    accepted_by: text(),
    accepted_at: text(),
    handoff_inputs: text({ mode: 'json' }).$type<PlanHandoffInput[]>(),
    inputs_received_at: text(),
    inputs_used_at: text(),
  },
  (table) => [uniqueIndex('plan_step_attempts_number').on(table.plan_step_id, table.attempt_no)],
);

export const planHandoffs = sqliteTable(
  'plan_handoffs',
  {
    ...baseColumns(),
    step_id: text()
      .notNull()
      .references(() => planSteps.id, { onDelete: 'cascade' }),
    // Keep the version visible even if the run is later removed.
    attempt_id: text().references(() => planStepAttempts.id, { onDelete: 'set null' }),
    version: integer().notNull(),
    released_by: text().notNull(),
    revoked_at: text(),
    revoked_by: text(),
    published: integer({ mode: 'boolean' }).notNull(),
    evidence: text({ mode: 'json' }).$type<PlanHandoffEvidence>().notNull(),
  },
  (table) => [uniqueIndex('plan_handoffs_version').on(table.step_id, table.version)],
);
