import { z } from 'zod';
import { baseShape, idSchema, jsonRecordSchema } from '../common.ts';
import { runStatusSchema, runUsageSchema } from './run.ts';

export const RUN_EVENT_TYPES = [
  'log',
  'tool_call',
  'tool_result',
  'message',
  'status',
  'approval',
  'artifact',
  'usage',
] as const;
/** Optional code of a text Runlane wrote itself, next to its German words. */
const systemTextShape = {
  code: z.string().max(80).optional().catch(undefined),
  params: z.record(z.string(), z.unknown()).optional().catch(undefined),
};
export const runEventTypeSchema = z.enum(RUN_EVENT_TYPES);
export type RunEventType = z.infer<typeof runEventTypeSchema>;

function event<T extends RunEventType, P extends z.ZodType>(type: T, payload: P) {
  return z.object({ type: z.literal(type), payload });
}

/** Normalised event as produced by an executor (without run id and sequence number). */
export const runEventDataSchema = z.discriminatedUnion('type', [
  event(
    'log',
    z.object({
      level: z.enum(['debug', 'info', 'warn', 'error']),
      message: z.string(),
      ...systemTextShape,
    }),
  ),
  event('tool_call', z.object({ call_id: z.string(), tool: z.string(), input: z.unknown() })),
  event(
    'tool_result',
    z.object({ call_id: z.string(), output: z.unknown(), is_error: z.boolean() }),
  ),
  event('message', z.object({ role: z.enum(['assistant', 'user', 'system']), text: z.string() })),
  event(
    'status',
    z.object({ status: runStatusSchema, reason: z.string().optional(), ...systemTextShape }),
  ),
  event(
    'approval',
    z.object({
      approval_id: idSchema,
      status: z.enum(['pending', 'approved', 'rejected', 'expired']),
    }),
  ),
  event(
    'artifact',
    z.object({ name: z.string(), sha256: z.string(), size: z.number().int().optional() }),
  ),
  event('usage', runUsageSchema),
]);
export type RunEventData = z.infer<typeof runEventDataSchema>;

/** Stored event; secrets in `payload` are redacted before writing. */
export const runEventSchema = z.object({
  ...baseShape,
  run_id: idSchema,
  seq: z.number().int().nonnegative(),
  type: runEventTypeSchema,
  payload: jsonRecordSchema,
});
export type RunEventRecord = z.infer<typeof runEventSchema>;
