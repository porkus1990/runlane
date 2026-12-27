/**
 * Request and response schemas of the sync API (SY-4). Requests are strict (unknown fields are
 * rejected) and bounded; responses are the shapes the OpenAPI document publishes. None of them
 * has a field for credentials: a source only names its connection by id.
 */
import { z } from 'zod';
import {
  idSchema,
  jsonRecordSchema,
  projectSlugSchema,
  syncBoardStateSchema,
  syncConflictRuleSchema,
  syncDirectionSchema,
  syncMappingSchema,
  syncNewBoardBehaviorSchema,
  syncStatusSchema,
  timestampSchema,
} from '@runlane/shared';

export const SYNC_API_LIMITS = {
  /** Boards linked in one request. */
  linkBatch: 50,
  pageDefault: 50,
  pageMax: 200,
  previewMax: 200,
  schedule: 100,
  profile: 100,
} as const;

const name = z.string().trim().min(1).max(100);
const connectorName = z.string().regex(/^[a-z][a-z0-9-]{1,63}$/);
const schedule = z.string().trim().min(1).max(SYNC_API_LIMITS.schedule);
const profile = z.string().min(1).max(SYNC_API_LIMITS.profile);
/** Statuses a person may set; `error` is set by the engine only. */
const settableStatus = z.enum(['active', 'paused']);

export const sourceCreateSchema = z.strictObject({
  connector: connectorName,
  name,
  config: jsonRecordSchema.default({}),
  connection_id: idSchema.nullable().default(null),
  schedule: schedule.nullable().default(null),
  new_boards: syncNewBoardBehaviorSchema.default('propose'),
});
export type SourceCreate = z.infer<typeof sourceCreateSchema>;

export const sourceUpdateSchema = z.strictObject({
  name: name.optional(),
  config: jsonRecordSchema.optional(),
  connection_id: idSchema.nullable().optional(),
  schedule: schedule.nullable().optional(),
  new_boards: syncNewBoardBehaviorSchema.optional(),
  status: settableStatus.optional(),
});
export type SourceUpdate = z.infer<typeof sourceUpdateSchema>;

/** Mapping source for a link: a stored profile of the connector, or an own mapping; never both. */
const mappingChoice = {
  profile: profile.optional(),
  mapping: syncMappingSchema.optional(),
  direction: syncDirectionSchema.optional(),
  conflict_rule: syncConflictRuleSchema.optional(),
};
const oneMapping = (v: { profile?: unknown; mapping?: unknown }) =>
  !(v.profile !== undefined && v.mapping !== undefined);
const oneMappingMessage = { message: 'Entweder profile oder mapping, nicht beides.' };

export const linkCreateSchema = z
  .strictObject({ board_id: idSchema, ...mappingChoice })
  .refine(oneMapping, oneMappingMessage);
export type LinkCreate = z.infer<typeof linkCreateSchema>;

export const linkUpdateSchema = z.strictObject({
  direction: syncDirectionSchema.optional(),
  mapping: syncMappingSchema.optional(),
  conflict_rule: syncConflictRuleSchema.optional(),
  status: settableStatus.optional(),
});
export type LinkUpdate = z.infer<typeof linkUpdateSchema>;

export const newProjectSchema = z.strictObject({ name, slug: projectSlugSchema.optional() });

export const boardsLinkSchema = z.strictObject({
  /** Language of the column names of projects that are created. */
  locale: z.enum(['de', 'en']).optional(),
  boards: z
    .array(
      z
        .strictObject({
          /** Id of the board row (`GET .../boards`), not the external board id. */
          board_id: idSchema,
          project_id: z.string().min(1).max(100).optional(),
          create: newProjectSchema.optional(),
          ...mappingChoice,
        })
        .refine((v) => (v.project_id === undefined) !== (v.create === undefined), {
          message: 'Entweder project_id oder create angeben.',
        })
        .refine(oneMapping, oneMappingMessage),
    )
    .min(1)
    .max(SYNC_API_LIMITS.linkBatch),
});
export type BoardsLink = z.infer<typeof boardsLinkSchema>;

export const resolveSchema = z.strictObject({ choice: z.enum(['external', 'local']) });

export const hintResolveSchema = z.strictObject({
  choice: z.enum(['external', 'local']),
  /** Each hint with the `seen` stamp that was shown with it. */
  hints: z
    .array(z.strictObject({ id: idSchema, seen: z.string().min(1).max(100) }))
    .min(1)
    .max(100),
});

const page = {
  cursor: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(SYNC_API_LIMITS.pageMax).optional(),
};
export const pageQuerySchema = z.strictObject(page);
export const boardsQuerySchema = z.strictObject({
  ...page,
  state: syncBoardStateSchema.optional(),
});

// ---- Responses ------------------------------------------------------------------------------

export const connectorViewSchema = z.object({
  name: z.string(),
  version: z.string(),
  title: z.string(),
  capabilities: z.array(z.string()),
  /** JSON Schema of the source configuration, for forms. */
  config_schema: z.record(z.string(), z.unknown()),
  /** Names of the stored mapping profiles of the connector (usable as `profile` when linking). */
  profiles: z.array(z.string()),
});

export const sourceViewSchema = z.object({
  id: idSchema,
  created_at: timestampSchema,
  updated_at: timestampSchema,
  connector: z.string(),
  name: z.string(),
  config: jsonRecordSchema,
  connection_id: idSchema.nullable(),
  schedule: z.string().nullable(),
  new_boards: syncNewBoardBehaviorSchema,
  status: syncStatusSchema,
  last_run_at: timestampSchema.nullable(),
  next_run_at: timestampSchema.nullable(),
  last_error_code: z.string().nullable(),
});

export const boardViewSchema = z.object({
  id: idSchema,
  external_board_id: z.string(),
  name: z.string(),
  state: syncBoardStateSchema,
  last_seen_at: timestampSchema,
  links: z.array(z.object({ id: idSchema, project_id: idSchema })),
});

export const linkViewSchema = z.object({
  id: idSchema,
  created_at: timestampSchema,
  updated_at: timestampSchema,
  project_id: idSchema,
  source: z.object({ id: idSchema, name: z.string(), connector: z.string() }),
  board: z.object({ id: idSchema, external_board_id: z.string(), name: z.string() }),
  direction: syncDirectionSchema,
  mapping: syncMappingSchema,
  conflict_rule: syncConflictRuleSchema,
  status: syncStatusSchema,
  last_run_at: timestampSchema.nullable(),
  next_run_at: timestampSchema.nullable(),
  last_error_code: z.string().nullable(),
  open_conflicts: z.number().int(),
  /** Only for links that do not write: cards whose values would be sent after turning that on. */
  unreported_cards: z.number().int().optional(),
});

export const runViewSchema = z.object({
  id: idSchema,
  link_id: idSchema.nullable(),
  kind: z.enum(['pull', 'push', 'discover']),
  status: z.enum(['running', 'succeeded', 'failed']),
  started_at: timestampSchema,
  finished_at: timestampSchema.nullable(),
  counts: z.record(z.string(), z.number()),
  error_code: z.string().nullable(),
});

export const conflictViewSchema = z.object({
  id: idSchema,
  created_at: timestampSchema,
  link_id: idSchema,
  item_id: idSchema,
  card_id: idSchema.nullable(),
  external_id: z.string(),
  field: z.string(),
  state: z.enum(['open', 'resolved']),
});

export const conflictValuesSchema = z.object({
  field: z.string(),
  local: z.string().nullable(),
  external: z.string().nullable(),
  external_error: z.enum(['unreadable', 'missing']).nullable(),
});

export const cardHintsSchema = z.object({
  hints: z.array(
    conflictValuesSchema.extend({ id: idSchema, local_changed: z.boolean(), seen: z.string() }),
  ),
  unsent: z.array(
    z.object({
      field: z.string(),
      reason: z.enum([
        'unknown_status',
        'rejected',
        'waiting_review',
        'review_rejected',
        'unreachable',
        'gone',
        'import_only',
        'pending',
      ]),
      url: z.string().nullable(),
      link_id: idSchema,
    }),
  ),
  source: z.object({ id: idSchema, name: z.string() }).nullable(),
});

export const hintSummarySchema = z.object({
  cards: z.array(
    z.object({ card_id: idSchema, hints: z.number().int(), unsent: z.number().int() }),
  ),
});

export const hintsResolvedSchema = z.object({ resolved: z.number().int() });

export const previewViewSchema = z.object({
  changes: z.array(
    z.object({
      kind: z.enum(['create', 'update', 'archive', 'conflict', 'push']),
      external_id: z.string(),
      title: z.string(),
      fields: z.array(z.string()),
    }),
  ),
  total: z.number().int(),
  truncated: z.boolean(),
});

export const linkBatchResultSchema = z.object({
  links: z.array(
    z.object({
      link: linkViewSchema,
      project: z.object({ id: idSchema, slug: z.string(), created: z.boolean() }),
    }),
  ),
});
