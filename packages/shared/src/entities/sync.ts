import { z } from 'zod';
import { baseShape, idSchema, timestampSchema } from '../common.ts';
import { columnRoleSchema } from './column.ts';

/** Types for sync sources, links, items and conflicts. */

export const SYNC_DIRECTIONS = ['import', 'two_way'] as const;
export const syncDirectionSchema = z.enum(SYNC_DIRECTIONS);
export type SyncDirection = z.infer<typeof syncDirectionSchema>;

/**
 * `runlane_leads` (default): the card belongs to Runlane, changes of the source become hints that a person takes
 * over or dismisses, and local changes win on the way back.
 */
export const SYNC_CONFLICT_RULES = [
  'runlane_leads',
  'manual',
  'external_wins',
  'local_wins',
  'latest_wins',
] as const;
export const syncConflictRuleSchema = z.enum(SYNC_CONFLICT_RULES);
export type SyncConflictRule = z.infer<typeof syncConflictRuleSchema>;

/** What a source does with boards it newly discovers. */
export const SYNC_NEW_BOARD_BEHAVIORS = ['propose', 'auto_create', 'ignore'] as const;
export const syncNewBoardBehaviorSchema = z.enum(SYNC_NEW_BOARD_BEHAVIORS);
export type SyncNewBoardBehavior = z.infer<typeof syncNewBoardBehaviorSchema>;

export const SYNC_BOARD_STATES = ['linked', 'proposed', 'ignored'] as const;
export const syncBoardStateSchema = z.enum(SYNC_BOARD_STATES);
export type SyncBoardState = z.infer<typeof syncBoardStateSchema>;

export const SYNC_STATUSES = ['active', 'paused', 'error'] as const;
export const syncStatusSchema = z.enum(SYNC_STATUSES);
export type SyncStatus = z.infer<typeof syncStatusSchema>;

export const SYNC_CONFLICT_STATES = ['open', 'resolved'] as const;
export const syncConflictStateSchema = z.enum(SYNC_CONFLICT_STATES);
export type SyncConflictState = z.infer<typeof syncConflictStateSchema>;

/** Hard bounds for mapping data (CLAUDE.md: every input has length and count limits). */
export const SYNC_MAPPING_LIMITS = {
  statuses: 100,
  fields: 100,
  listed: 100,
  name: 200,
} as const;

const externalName = z.string().min(1).max(SYNC_MAPPING_LIMITS.name);

/** Where an external status value lands: a column role or one concrete column. */
export const syncStatusTargetSchema = z.union([
  z.strictObject({ role: columnRoleSchema }),
  z.strictObject({ column_id: idSchema }),
]);
export type SyncStatusTarget = z.infer<typeof syncStatusTargetSchema>;

export const SYNC_CARD_FIELDS = ['title', 'text', 'priority', 'labels', 'type'] as const;
export const syncCardFieldSchema = z.enum(SYNC_CARD_FIELDS);
export type SyncCardField = z.infer<typeof syncCardFieldSchema>;

/** A card field or a free key/value field (`custom`). */
export const syncFieldTargetSchema = z.union([
  z.strictObject({ field: syncCardFieldSchema }),
  z.strictObject({ custom: z.string().min(1).max(SYNC_MAPPING_LIMITS.name) }),
]);
export type SyncFieldTarget = z.infer<typeof syncFieldTargetSchema>;

/**
 * Mapping between an external board and a project. Data, not code: profiles such as "Personal Cockpit" are only
 * stored mappings. `status_field` names the external field whose value is looked up in `statuses`.
 */
export const syncMappingSchema = z.strictObject({
  status_field: externalName.nullable().default(null),
  statuses: z
    .array(z.strictObject({ external: externalName, target: syncStatusTargetSchema }))
    .max(SYNC_MAPPING_LIMITS.statuses)
    .default([]),
  fields: z
    .array(z.strictObject({ external: externalName, target: syncFieldTargetSchema }))
    .max(SYNC_MAPPING_LIMITS.fields)
    .default([]),
  /** External fields that may be written back (allowlist; empty = nothing is written). */
  writable: z.array(externalName).max(SYNC_MAPPING_LIMITS.listed).default([]),
  /** External fields that are never written, even if listed in `writable` (protected wins). */
  protected: z.array(externalName).max(SYNC_MAPPING_LIMITS.listed).default([]),
  /** Explicit owner approval to map into columns with a trigger role (rule 1); default: forbidden. */
  allow_trigger_columns: z.boolean().default(false),
  /**
   * Explicit owner choice (SY-3b): a card that a person archives is deleted in the external system too. Only has
   * an effect for a `two_way` link and a connector with the capability `delete`; default: never.
   */
  propagate_delete: z.boolean().optional(),
});
export type SyncMapping = z.infer<typeof syncMappingSchema>;

/** True if the external field may be written back: on the allowlist and not protected. */
export function isFieldWritable(mapping: SyncMapping, external: string): boolean {
  return mapping.writable.includes(external) && !mapping.protected.includes(external);
}

export const syncSourceSchema = z.object({
  ...baseShape,
  connector: z.string().min(1),
  name: z.string().min(1).max(100),
  /** Non-secret connector configuration. */
  config: z.record(z.string(), z.unknown()),
  connection_id: idSchema.nullable(),
  schedule: z.string().nullable(),
  new_boards: syncNewBoardBehaviorSchema,
  status: syncStatusSchema,
  last_error_code: z.string().nullable(),
});
export type SyncSource = z.infer<typeof syncSourceSchema>;

export const syncBoardSchema = z.object({
  ...baseShape,
  source_id: idSchema,
  external_board_id: z.string().min(1),
  name: z.string(),
  last_seen_at: timestampSchema,
  state: syncBoardStateSchema,
});
export type SyncBoard = z.infer<typeof syncBoardSchema>;

export const syncLinkSchema = z.object({
  ...baseShape,
  source_id: idSchema,
  board_id: idSchema,
  project_id: idSchema,
  direction: syncDirectionSchema,
  mapping: syncMappingSchema,
  conflict_rule: syncConflictRuleSchema,
  status: syncStatusSchema,
  cursor: z.string().nullable(),
});
export type SyncLink = z.infer<typeof syncLinkSchema>;

export const syncItemSchema = z.object({
  ...baseShape,
  link_id: idSchema,
  external_id: z.string().min(1),
  card_id: idSchema.nullable(),
  external_version: z.string().nullable(),
  /** Hashes of the last synchronised value per field and side (base for three-way comparison). */
  base_hashes: z.record(z.string(), z.string()),
  last_synced_at: timestampSchema,
});
export type SyncItem = z.infer<typeof syncItemSchema>;

export const syncConflictSchema = z.object({
  ...baseShape,
  link_id: idSchema,
  item_id: idSchema,
  field: z.string().min(1),
  state: syncConflictStateSchema,
  resolved_at: timestampSchema.nullable(),
});
export type SyncConflict = z.infer<typeof syncConflictSchema>;
