import { z } from 'zod';
import { approvalLevelSchema, baseShape } from '../common.ts';
import { columnRoleSchema } from './column.ts';

export const projectSlugSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/)
  .max(40);

export const projectDefaultsSchema = z.object({
  runner: z.string().optional(),
  executor: z.string().optional(),
  model: z.string().optional(),
  approval_level: approvalLevelSchema.optional(),
  branch_prefix: z.string().optional(),
  /** Require successful GitHub checks for local acceptance and merge unless explicitly waived. */
  require_pr_checks: z.boolean().optional(),
  independent_approval: z.boolean().optional(),
  test_command: z.string().optional(),
  setup_command: z.string().optional(),
  max_parallel_runs: z.number().int().positive().optional(),
  /** Overrides the standard card movement (PLAN 7.2), e.g. `{ "failed": "todo" }`. */
  card_movement: z
    .partialRecord(z.enum(['started', 'waiting', 'pr_opened', 'done', 'failed']), columnRoleSchema)
    .optional(),
  /** Issue mirroring (PLAN 10.3). */
  issue_sync: z.enum(['off', 'import', 'two_way']).optional(),
});
export type ProjectDefaults = z.infer<typeof projectDefaultsSchema>;

export const projectSchema = z.object({
  ...baseShape,
  slug: projectSlugSchema,
  name: z.string().min(1),
  description: z.string(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  archived: z.boolean(),
  defaults: projectDefaultsSchema,
  /** Free text handed to every run as project rules. */
  rules: z.string(),
  sort: z.string(),
  /** Next running card number (`SLUG-42`); never reused after a card is deleted. */
  next_card_number: z.number().int().positive(),
});
export type Project = z.infer<typeof projectSchema>;

const editable = {
  slug: projectSlugSchema,
  name: z.string().min(1).max(100),
  description: z.string(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  defaults: projectDefaultsSchema,
  rules: z.string(),
};

export const projectCreateSchema = z.object({
  slug: editable.slug,
  name: editable.name,
  description: editable.description.default(''),
  icon: editable.icon.default(null),
  color: editable.color.default(null),
  defaults: editable.defaults.default({}),
  rules: editable.rules.default(''),
});
export type ProjectCreate = z.input<typeof projectCreateSchema>;
export const projectUpdateSchema = z.object({ ...editable, archived: z.boolean() }).partial();
export type ProjectUpdate = z.infer<typeof projectUpdateSchema>;
