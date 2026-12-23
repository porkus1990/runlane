import { z } from 'zod';
import { baseShape, idSchema, timestampSchema } from '../common.ts';

export const sessionSchema = z.object({
  ...baseShape,
  user_id: idSchema,
  token_hash: z.string(),
  expires_at: timestampSchema,
  last_used_at: timestampSchema.nullable(),
  device: z.string().nullable(),
  ip_prefix: z.string().nullable(),
});
export type Session = z.infer<typeof sessionSchema>;
