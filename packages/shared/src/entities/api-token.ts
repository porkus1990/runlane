import { z } from 'zod';
import { baseShape, idSchema, timestampSchema } from '../common.ts';

export const API_SCOPES = ['runner', 'mcp', 'api:read', 'api:write'] as const;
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
});
export type ApiTokenCreate = z.input<typeof apiTokenCreateSchema>;
