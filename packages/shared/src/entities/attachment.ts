import { z } from 'zod';
import { baseShape, idSchema } from '../common.ts';

export const attachmentSchema = z.object({
  ...baseShape,
  card_id: idSchema.nullable(),
  run_id: idSchema.nullable(),
  filename: z.string().min(1),
  mime_type: z.string(),
  size: z.number().int().nonnegative(),
  sha256: z.string().length(64),
  /** Path relative to the data directory. */
  path: z.string().min(1),
});
export type Attachment = z.infer<typeof attachmentSchema>;
