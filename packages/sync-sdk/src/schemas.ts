import { z } from 'zod';
import { SYNC_LIMITS as L } from './limits.ts';

export const CONNECTOR_CAPABILITIES = ['pull', 'push', 'comments', 'webhook', 'delete'] as const;
export const connectorCapabilitySchema = z.enum(CONNECTOR_CAPABILITIES);
export type ConnectorCapability = z.infer<typeof connectorCapabilitySchema>;

export const FIELD_TYPES = [
  'string',
  'text',
  'number',
  'boolean',
  'datetime',
  'string_list',
  'json',
] as const;
export const fieldTypeSchema = z.enum(FIELD_TYPES);
export type FieldType = z.infer<typeof fieldTypeSchema>;

const id = z.string().min(1).max(L.maxIdLength);
const cursor = z.string().min(1).max(L.maxCursorLength);
const name = z.string().max(L.maxNameLength);
const timestamp = z.iso.datetime();

/** A JSON value; field values must be JSON so they can be stored and hashed. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

function byteSize(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? '').length;
}

/** Field values are bounded by serialized size (`maxFieldBytes`). */
const fieldValue = jsonValueSchema.refine((v) => byteSize(v) <= L.maxFieldBytes, {
  message: `field larger than ${L.maxFieldBytes} bytes`,
});
export const fieldsSchema = z
  .record(z.string().min(1).max(L.maxNameLength), fieldValue)
  .refine((r) => Object.keys(r).length <= L.maxFieldsPerItem, { message: 'too many fields' });
export type Fields = z.infer<typeof fieldsSchema>;

export const externalFieldSchema = z.strictObject({
  key: z.string().min(1).max(L.maxNameLength),
  label: name,
  type: fieldTypeSchema,
  writable: z.boolean().default(false),
});
export type ExternalField = z.infer<typeof externalFieldSchema>;

export const connectorDescriptionSchema = z.strictObject({
  /** Stable machine name, e.g. `git-files`. */
  name: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  title: name,
  capabilities: z.array(connectorCapabilitySchema).min(1).max(CONNECTOR_CAPABILITIES.length),
  /** JSON Schema of the configuration (`z.toJSONSchema(configSchema)`), for forms in the UI. */
  configJsonSchema: z.record(z.string(), z.unknown()),
  fields: z.array(externalFieldSchema).max(L.maxFieldsPerItem),
});
export type ConnectorDescription = z.infer<typeof connectorDescriptionSchema>;

export const boardSummarySchema = z.strictObject({
  boardId: id,
  name,
  updatedAt: timestamp,
  columns: z
    .array(z.strictObject({ id, title: name }))
    .max(L.maxFieldsPerItem)
    .optional(),
});
export type BoardSummary = z.infer<typeof boardSummarySchema>;

/**
 * `truncated` means: the system cut the result off and the missing part is NOT reachable through `nextCursor`.
 * A connector must never drop data silently.
 */
export const boardPageSchema = z.strictObject({
  boards: z.array(boardSummarySchema).max(L.maxBoardsPerPage),
  nextCursor: cursor.nullable(),
  truncated: z.boolean(),
});
export type BoardPage = z.infer<typeof boardPageSchema>;

export const commentSchema = z.strictObject({
  externalId: id,
  author: name.nullable(),
  body: z.string().refine((v) => byteSize(v) <= L.maxFieldBytes, { message: 'comment too large' }),
  createdAt: timestamp,
});
export type ExternalComment = z.infer<typeof commentSchema>;

export const externalItemSchema = z.strictObject({
  externalId: id,
  /** Opaque version/ETag; changes whenever the item changes. */
  version: id,
  updatedAt: timestamp,
  fields: fieldsSchema,
  comments: z.array(commentSchema).max(L.maxCommentsPerItem).optional(),
  /** True if the item no longer exists (or is archived) in the external system. */
  deleted: z.boolean().optional(),
  /** A change of this item waits in a review (for example a pull request) or was closed without being merged. */
  review: z
    .strictObject({ state: z.enum(['open', 'closed']), url: z.url().max(2000).optional() })
    .optional(),
});
export type ExternalItem = z.infer<typeof externalItemSchema>;

export const pullPageSchema = z.strictObject({
  items: z.array(externalItemSchema).max(L.maxItemsPerPage),
  nextCursor: cursor.nullable(),
  truncated: z.boolean(),
  /** Entries of the external board that were not usable (for example without an id) and left out; counted by the run. */
  skipped: z.number().int().min(0).max(1_000_000).optional(),
  /** A pull from cursor `null` lists every item, nothing skipped or truncated: a known item not listed is gone. */
  complete: z.literal(true).optional(),
});
export type PullPage = z.infer<typeof pullPageSchema>;

export const listBoardsInputSchema = z.strictObject({ cursor: cursor.nullable() });
export type ListBoardsInput = z.infer<typeof listBoardsInputSchema>;

export const pullInputSchema = z.strictObject({
  boardId: id,
  cursor: cursor.nullable(),
  /** Hint: only items changed since then are needed; a connector may return more, never less. */
  since: timestamp.nullable(),
});
export type PullInput = z.infer<typeof pullInputSchema>;

export const CHANGE_OPS = ['create', 'update', 'delete'] as const;

export const changeSchema = z.strictObject({
  /** Same key = same change: replaying it must not apply twice. */
  idempotencyKey: z.string().min(1).max(L.maxIdLength),
  op: z.enum(CHANGE_OPS),
  /** `null` for `create`. */
  externalId: id.nullable(),
  /** Version the change is based on (`null` for `create`); a mismatch is a `conflict`. */
  baseVersion: id.nullable(),
  fields: fieldsSchema,
});
export type Change = z.infer<typeof changeSchema>;

export const pushInputSchema = z.strictObject({
  boardId: id,
  changes: z.array(changeSchema).min(1).max(L.maxChangesPerPush),
});
export type PushInput = z.infer<typeof pushInputSchema>;

export const REJECT_CODES = [
  'field_not_writable',
  'invalid_value',
  'not_supported',
  'not_found',
  'too_large',
] as const;
export const rejectCodeSchema = z.enum(REJECT_CODES);
export type RejectCode = z.infer<typeof rejectCodeSchema>;

/** One result per change, in the same order, with the idempotency key of the change. */
export const changeResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('applied'),
    idempotencyKey: z.string().min(1).max(L.maxIdLength),
    externalId: id,
    version: id,
    /** External fields of the change the system has no place for; they were not written, the rest was. */
    skipped: z.array(z.string().min(1).max(64)).max(50).optional(),
  }),
  z.strictObject({
    status: z.literal('conflict'),
    idempotencyKey: z.string().min(1).max(L.maxIdLength),
    code: z.literal('version_mismatch'),
    currentVersion: id.nullable(),
  }),
  z.strictObject({
    status: z.literal('rejected'),
    idempotencyKey: z.string().min(1).max(L.maxIdLength),
    code: rejectCodeSchema,
  }),
]);
export type ChangeResult = z.infer<typeof changeResultSchema>;
export const pushResultSchema = z.array(changeResultSchema).max(L.maxChangesPerPush);

export const addCommentInputSchema = z.strictObject({
  boardId: id,
  externalId: id,
  idempotencyKey: z.string().min(1).max(L.maxIdLength),
  body: z
    .string()
    .min(1)
    .refine((v) => byteSize(v) <= L.maxFieldBytes, { message: 'comment too large' }),
});
export type AddCommentInput = z.infer<typeof addCommentInputSchema>;
export const addCommentResultSchema = z.strictObject({ commentId: id });
export type AddCommentResult = z.infer<typeof addCommentResultSchema>;

export const webhookRequestSchema = z.strictObject({
  headers: z.record(z.string(), z.string()),
  /** Raw body text; signatures are checked against exactly these bytes. */
  body: z.string().max(1024 * 1024),
  /**
   * Webhook secret of the link (SY-5), if the instance has one. Additive: connectors written before still
   * work and may ignore it. Only verify against it; never log, store or send it anywhere.
   */
  secret: z.string().min(1).max(256).optional(),
});
export type WebhookRequest = z.infer<typeof webhookRequestSchema>;
export const webhookVerdictSchema = z.strictObject({
  valid: z.boolean(),
  /** Unique id of this delivery (SY-5), if the system sends one; the server drops repeated ids (replay). */
  deliveryId: z.string().min(1).max(100).optional(),
  /** Boards that changed, if the payload says so (otherwise the engine pulls all linked boards). */
  boardIds: z.array(id).max(L.maxBoardsPerPage).optional(),
});
export type WebhookVerdict = z.infer<typeof webhookVerdictSchema>;
