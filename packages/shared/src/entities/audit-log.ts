import { z } from 'zod';
import { actorSchema, baseShape, jsonRecordSchema } from '../common.ts';

export const auditLogSchema = z.object({
  ...baseShape,
  actor: actorSchema,
  /** E.g. `auth.login`, `approval.decided`, `secret.used`. */
  action: z.string().min(1),
  target: z.string().nullable(),
  details: jsonRecordSchema,
});
export type AuditLogEntry = z.infer<typeof auditLogSchema>;
