import { z } from 'zod';
import { baseShape, idSchema, jsonRecordSchema, timestampSchema } from '../common.ts';

export const APPROVAL_KINDS = ['plan', 'tool_call', 'merge', 'create_repo', 'send'] as const;
export const approvalKindSchema = z.enum(APPROVAL_KINDS);
export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const;
export const approvalStatusSchema = z.enum(APPROVAL_STATUSES);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

export const approvalSchema = z.object({
  ...baseShape,
  run_id: idSchema,
  card_id: idSchema,
  kind: approvalKindSchema,
  /** Exactly what is going to happen, e.g. the finished mail. */
  request: jsonRecordSchema,
  status: approvalStatusSchema,
  decided_by: z.string().nullable(),
  decided_at: timestampSchema.nullable(),
  note: z.string().nullable(),
  expires_at: timestampSchema.nullable(),
});
export type Approval = z.infer<typeof approvalSchema>;

export const approvalDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().nullable().default(null),
});
export type ApprovalDecision = z.input<typeof approvalDecisionSchema>;
