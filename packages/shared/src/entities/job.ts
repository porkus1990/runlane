import { z } from 'zod';
import { baseShape, idSchema, jsonRecordSchema, timestampSchema } from '../common.ts';

export const jobSchema = z.object({
  ...baseShape,
  type: z.string().min(1),
  payload: jsonRecordSchema,
  run_at: timestampSchema,
  lease_until: timestampSchema.nullable(),
  attempts: z.number().int().nonnegative(),
  last_error: z.string().nullable(),
  run_id: idSchema.nullable(),
});
export type Job = z.infer<typeof jobSchema>;
