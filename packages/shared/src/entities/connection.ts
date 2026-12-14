import { z } from 'zod';
import { baseShape, idSchema, jsonRecordSchema, timestampSchema } from '../common.ts';

/** Built-in connection types; plugins may define further ones, hence `type` is a free string. */
export const BUILTIN_CONNECTION_TYPES = [
  'github',
  'gitea',
  'gitlab',
  'anthropic',
  'google',
  'openai',
  'gemini',
] as const;

export const CONNECTION_STATUSES = ['unchecked', 'ok', 'error'] as const;

export const connectionSchema = z.object({
  ...baseShape,
  type: z.string().min(1),
  name: z.string().min(1),
  /** Non-secret configuration. */
  config: jsonRecordSchema,
  secret_ref: idSchema.nullable(),
  status: z.enum(CONNECTION_STATUSES),
  scopes: z.array(z.string()),
  last_checked_at: timestampSchema.nullable(),
});
export type Connection = z.infer<typeof connectionSchema>;

/** Connection as returned by the API: the secret only ever appears masked (`ghp_…a1F3`). */
export const publicConnectionSchema = connectionSchema
  .omit({ secret_ref: true })
  .extend({ secret_hint: z.string().nullable() });
export type PublicConnection = z.infer<typeof publicConnectionSchema>;

export const connectionCreateSchema = z.object({
  type: z.string().min(1),
  name: z.string().min(1).max(100),
  config: jsonRecordSchema.default({}),
  secret: z.string().min(1).optional(),
});
export type ConnectionCreate = z.input<typeof connectionCreateSchema>;
