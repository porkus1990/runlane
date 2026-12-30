import { z } from 'zod';
import {
  approvalLevelSchema,
  baseShape,
  cardKindSchema,
  idSchema,
  jsonRecordSchema,
  timestampSchema,
} from '../common.ts';

export const CARD_PRIORITIES = ['hoch', 'mittel', 'niedrig'] as const;
export const cardPrioritySchema = z.enum(CARD_PRIORITIES);
export type CardPriority = z.infer<typeof cardPrioritySchema>;

export const agentConfigSchema = z.object({
  repo_id: idSchema.optional(),
  profile: z.enum(['developer', 'reviewer', 'designer', 'tester', 'planner']).optional(),
  review_after_success: z.enum(['same', 'claude-code', 'agent-sdk']).optional(),
  executor: z.string().optional(),
  /** Model name or `auto`. */
  model: z.string().optional(),
  model_requirements: z
    .strictObject({
      tools: z.array(z.string().min(1).max(100)).max(25).optional(),
      context_bytes: z.number().int().positive().optional(),
    })
    .optional(),
  approval_level: approvalLevelSchema.optional(),
  max_runtime_min: z.number().int().positive().optional(),
  max_cost_usd: z.number().positive().optional(),
  /** Per-run caps (HL-4); never above the project or instance cap. */
  max_turns: z.number().int().positive().optional(),
  max_tokens: z.number().int().positive().optional(),
  /** Plugin tools released for this card, e.g. `gmail.send`. */
  tools: z.array(z.string()).optional(),
  runner_selector: z
    .object({ runner_id: z.string().optional(), labels: z.array(z.string()).optional() })
    .optional(),
});
export type AgentConfig = z.infer<typeof agentConfigSchema>;

/** What a recurring schedule does while an earlier child card is still open (HL-3). */
export const scheduleOverlapSchema = z.enum(['skip', 'queue', 'allow']);
export type ScheduleOverlap = z.infer<typeof scheduleOverlapSchema>;
export const DEFAULT_SCHEDULE_OVERLAP: ScheduleOverlap = 'skip';
export const DEFAULT_MAX_OPEN_CHILDREN = 3;

/** PLAN 7.3: either a single point in time or a cron expression. */
export const scheduleSchema = z.union([
  z.strictObject({ at: z.iso.datetime({ offset: true }) }),
  z.strictObject({
    cron: z.string().min(1),
    tz: z.string().min(1),
    until: z.iso.datetime({ offset: true }).nullable(),
    /** Optional so stored schedules stay valid; missing means `skip`. */
    overlap: scheduleOverlapSchema.optional(),
    /** Optional; missing means 3. */
    max_open_children: z.number().int().min(1).max(20).optional(),
  }),
]);
export type Schedule = z.infer<typeof scheduleSchema>;

export const externalRefSchema = z.looseObject({
  provider: z.string(),
  type: z.string(),
  id: z.string(),
  url: z.string().optional(),
});
export type ExternalRef = z.infer<typeof externalRefSchema>;

export const pullRequestSchema = z.object({
  url: z.url(),
  number: z.number().int().positive(),
  state: z.enum(['open', 'merged', 'closed']),
  checks: z.enum(['none', 'pending', 'success', 'failure', 'not_run']),
});
export type PullRequestState = z.infer<typeof pullRequestSchema>;

export const assigneeSchema = z.string().regex(/^(user|agent):.+$/);

export const cardSchema = z.object({
  ...baseShape,
  project_id: idSchema,
  column_id: idSchema,
  /** Running number per project, shown as `SLUG-42`. */
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  kind: cardKindSchema,
  /** Plugin card kind (manifest `card_kinds[].id`) when `kind` is `custom`. */
  custom_kind: z.string().nullable(),
  /** Values of kind-specific form fields (new project, plugin card kinds). */
  fields: jsonRecordSchema,
  priority: cardPrioritySchema,
  labels: z.array(z.string()),
  assignee: assigneeSchema.nullable(),
  agent_config: agentConfigSchema,
  /** Markdown list. */
  acceptance: z.string(),
  depends_on: z.array(idSchema),
  schedule: scheduleSchema.nullable(),
  due_at: timestampSchema.nullable(),
  sort: z.string(),
  external_ref: externalRefSchema.nullable(),
  branch: z.string().nullable(),
  pr: pullRequestSchema.nullable(),
  archived: z.boolean(),
});
export type Card = z.infer<typeof cardSchema>;

const editable = {
  title: z.string().min(1).max(300),
  body: z.string(),
  kind: cardKindSchema,
  custom_kind: z.string().nullable(),
  fields: jsonRecordSchema,
  priority: cardPrioritySchema,
  labels: z.array(z.string()),
  assignee: assigneeSchema.nullable(),
  agent_config: agentConfigSchema,
  acceptance: z.string(),
  depends_on: z.array(idSchema),
  schedule: scheduleSchema.nullable(),
  due_at: timestampSchema.nullable(),
};

export const cardCreateSchema = z.object({
  column_id: idSchema,
  title: editable.title,
  body: editable.body.default(''),
  kind: editable.kind.default('code'),
  custom_kind: editable.custom_kind.default(null),
  fields: editable.fields.default({}),
  priority: editable.priority.default('mittel'),
  labels: editable.labels.default([]),
  assignee: editable.assignee.default(null),
  agent_config: editable.agent_config.default({}),
  acceptance: editable.acceptance.default(''),
  depends_on: editable.depends_on.default([]),
  schedule: editable.schedule.default(null),
  due_at: editable.due_at.default(null),
});
export type CardCreate = z.input<typeof cardCreateSchema>;

export const cardUpdateSchema = z.object({ ...editable, archived: z.boolean() }).partial();
export type CardUpdate = z.infer<typeof cardUpdateSchema>;

/** Moves a card between two neighbours; `null` means start or end of the column. */
export const cardMoveSchema = z.object({
  column_id: idSchema,
  after_id: idSchema.nullable().default(null),
  before_id: idSchema.nullable().default(null),
  /** Into "Done" with an order: a running agent or an open pull request was confirmed. */
  confirm: z.boolean().optional(),
});
export type CardMove = z.input<typeof cardMoveSchema>;
