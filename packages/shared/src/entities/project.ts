import { z } from 'zod';
import { approvalLevelSchema, baseShape } from '../common.ts';
import { microsSchema } from '../costs.ts';
import { columnRoleSchema } from './column.ts';

export const projectSlugSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/)
  .max(40);

export const executionProfileSchema = z.enum(['trusted', 'isolated', 'no_shell']);
export type ExecutionProfile = z.infer<typeof executionProfileSchema>;

export const projectDefaultsSchema = z.object({
  runner: z.string().optional(),
  executor: z.string().optional(),
  model: z.string().optional(),
  model_data_class: z.enum(['standard', 'restricted']).optional(),
  approval_level: approvalLevelSchema.optional(),
  branch_prefix: z.string().optional(),
  /** Require successful GitHub checks for local acceptance and merge unless explicitly waived. */
  require_pr_checks: z.boolean().optional(),
  independent_approval: z.boolean().optional(),
  test_command: z.string().optional(),
  setup_command: z.string().optional(),
  /** Programs a runner must have; a code run stops before the agent starts if one is missing. */
  required_tools: z
    .array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/))
    .max(20)
    .optional(),
  execution_profile: executionProfileSchema.optional(),
  untrusted_code: z.boolean().optional(),
  strict_budget: z.boolean().optional(),
  daily_budget_micros: microsSchema.optional(),
  budget_timezone: z
    .string()
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    })
    .optional(),
  max_parallel_runs: z.number().int().positive().optional(),
  /** Overrides the standard card movement (PLAN 7.2), e.g. `{ "failed": "todo" }`. */
  card_movement: z
    .partialRecord(z.enum(['started', 'waiting', 'pr_opened', 'done', 'failed']), columnRoleSchema)
    .optional(),
  /** Issue mirroring (PLAN 10.3). */
  issue_sync: z.enum(['off', 'import', 'two_way']).optional(),
});
export type ProjectDefaults = z.infer<typeof projectDefaultsSchema>;

/** Missing values are legacy defaults. Malformed stored values must fail closed. */
export function executionProfileOf(defaults: ProjectDefaults): ExecutionProfile | null {
  const value = defaults.execution_profile;
  const parsed = executionProfileSchema.safeParse(value === undefined ? 'trusted' : value);
  if (!parsed.success) return null;
  return defaults.untrusted_code ? 'isolated' : parsed.data;
}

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
