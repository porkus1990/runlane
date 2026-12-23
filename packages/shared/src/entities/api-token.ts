import { z } from 'zod';
import { baseShape, idSchema, timestampSchema } from '../common.ts';

/** `worker` marks a one-time worker token (HW-1); it is only issued by the server, never by hand. */
export const API_SCOPES = ['runner', 'mcp', 'api:read', 'api:write', 'worker'] as const;
export const apiScopeSchema = z.enum(API_SCOPES);
export type ApiScope = z.infer<typeof apiScopeSchema>;

export const apiTokenSchema = z.object({
  ...baseShape,
  project_id: idSchema.nullable().default(null),
  name: z.string().min(1),
  hash: z.string(),
  scopes: z.array(apiScopeSchema),
  last_used_at: timestampSchema.nullable(),
  expires_at: timestampSchema.nullable(),
});
export type ApiToken = z.infer<typeof apiTokenSchema>;

export const publicApiTokenSchema = apiTokenSchema.omit({ hash: true });
export type PublicApiToken = z.infer<typeof publicApiTokenSchema>;

export const apiTokenCreateSchema = z.object({
  project_id: idSchema.nullable().default(null),
  allow_global: z.boolean().optional(),
  name: z.string().min(1).max(100),
  scopes: z.array(apiScopeSchema).min(1),
  expires_at: timestampSchema.nullable().default(null),
  /** Owner confirmation for write scopes without a project binding (HS-4); session only. */
  confirm_global_write: z.boolean().default(false),
});
export type ApiTokenCreate = z.input<typeof apiTokenCreateSchema>;

/** Scopes that let a token change data; without a project binding they need an explicit confirmation. */
export const WRITE_SCOPES: readonly ApiScope[] = ['api:write', 'mcp'];
export const hasWriteScope = (scopes: readonly ApiScope[]): boolean =>
  scopes.some((scope) => WRITE_SCOPES.includes(scope));
