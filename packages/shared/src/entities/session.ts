import { z } from 'zod';
import { baseShape, idSchema, timestampSchema } from '../common.ts';

export const sessionSchema = z.object({
  ...baseShape,
  user_id: idSchema,
  token_hash: z.string(),
  expires_at: timestampSchema,
});
export type Session = z.infer<typeof sessionSchema>;
