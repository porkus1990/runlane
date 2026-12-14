import { z } from 'zod';
import { approvalLevelSchema, baseShape, cardKindSchema, idSchema } from '../common.ts';

export const COLUMN_ROLES = [
  'backlog',
  'todo',
  'ready',
  'running',
  'review',
  'waiting',
  'done',
  'blocked',
  'custom',
] as const;
export const columnRoleSchema = z.enum(COLUMN_ROLES);
export type ColumnRole = z.infer<typeof columnRoleSchema>;

/** Automation of a column (PLAN 7.1). */
export const columnTriggerSchema = z.object({
  on_enter: z.enum(['start_run', 'none']),
  only_kinds: z.array(cardKindSchema).optional(),
  require_ready: z.boolean().optional(),
  executor: z.string().optional(),
  model: z.string().optional(),
  approval_level: approvalLevelSchema.optional(),
});
export type ColumnTrigger = z.infer<typeof columnTriggerSchema>;

export const columnSchema = z.object({
  ...baseShape,
  project_id: idSchema,
  name: z.string().min(1),
  /** Fractional index; sorts lexicographically. */
  sort: z.string(),
  role: columnRoleSchema,
  wip_limit: z.number().int().positive().nullable(),
  trigger: columnTriggerSchema.nullable(),
  collapsed: z.boolean(),
});
export type Column = z.infer<typeof columnSchema>;

const editable = {
  name: z.string().min(1).max(80),
  role: columnRoleSchema,
  wip_limit: z.number().int().positive().nullable(),
  trigger: columnTriggerSchema.nullable(),
  collapsed: z.boolean(),
};

export const columnCreateSchema = z.object({
  name: editable.name,
  role: editable.role.default('custom'),
  wip_limit: editable.wip_limit.default(null),
  trigger: editable.trigger.default(null),
  collapsed: editable.collapsed.default(false),
});
export type ColumnCreate = z.input<typeof columnCreateSchema>;
export const columnUpdateSchema = z.object(editable).partial();
export type ColumnUpdate = z.infer<typeof columnUpdateSchema>;

/** Standard board proposed for new and imported projects (PLAN 10.1). Names are user data, hence German. */
export const DEFAULT_COLUMNS: ReadonlyArray<{
  name: string;
  role: ColumnRole;
  trigger: ColumnTrigger | null;
}> = [
  { name: 'Ideen', role: 'backlog', trigger: null },
  { name: 'Bereit', role: 'todo', trigger: null },
  { name: 'Umsetzung', role: 'running', trigger: { on_enter: 'start_run', require_ready: true } },
  { name: 'Wartet auf dich', role: 'waiting', trigger: null },
  { name: 'Review', role: 'review', trigger: null },
  { name: 'Erledigt', role: 'done', trigger: null },
];
