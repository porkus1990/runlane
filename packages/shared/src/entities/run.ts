import { z } from 'zod';
import { baseShape, idSchema, timestampSchema } from '../common.ts';

export const RUN_STATUSES = [
  'queued',
  'claimed',
  'preparing',
  'running',
  'awaiting_approval',
  'needs_input',
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

/** State machine of a run (PLAN 5.6). Only the server changes the status. */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ['claimed', 'cancelled', 'failed'],
  claimed: ['preparing', 'failed', 'cancelled'],
  preparing: ['running', 'failed', 'cancelled', 'timed_out'],
  running: ['awaiting_approval', 'needs_input', 'succeeded', 'failed', 'cancelled', 'timed_out'],
  awaiting_approval: ['running', 'failed', 'cancelled', 'timed_out'],
  needs_input: ['running', 'failed', 'cancelled', 'timed_out'],
  succeeded: [],
  failed: [],
  cancelled: [],
  timed_out: [],
};

export function canTransition(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export function isFinalStatus(status: RunStatus): boolean {
  return RUN_TRANSITIONS[status].length === 0;
}

export const runUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
  cache_read_tokens: z.number().int().nonnegative().optional(),
  cache_write_tokens: z.number().int().nonnegative().optional(),
  cost_usd: z.number().nonnegative().optional(),
  duration_ms: z.number().int().nonnegative().optional(),
});
export type RunUsage = z.infer<typeof runUsageSchema>;

export const runResultSchema = z.object({
  summary: z.string(),
  /** The agent's own verdict (`report_result`): was the task carried out? */
  completed: z.boolean().optional(),
  /** What is missing if it was not. */
  missing: z.string().optional(),
  pr_url: z.url().optional(),
  /** Recorded by the runner on the published branch before executing tests. */
  revision: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  files_changed: z.array(z.string()).optional(),
  tests: z
    .object({ command: z.string(), passed: z.boolean(), output: z.string().optional() })
    .optional(),
  open_points: z.array(z.string()).optional(),
});
export type RunResult = z.infer<typeof runResultSchema>;

export const runSchema = z.object({
  ...baseShape,
  card_id: idSchema,
  attempt: z.number().int().positive(),
  status: runStatusSchema,
  runner_id: idSchema.nullable(),
  executor: z.string(),
  model: z.string().nullable(),
  /** Full prompt, stored for traceability. */
  prompt: z.string(),
  workdir: z.string().nullable(),
  branch: z.string().nullable(),
  started_at: timestampSchema.nullable(),
  finished_at: timestampSchema.nullable(),
  exit_reason: z.string().nullable(),
  usage: runUsageSchema.nullable(),
  result: runResultSchema.nullable(),
  /** E.g. the Claude session id, used to resume. */
  session_ref: z.string().nullable(),
  parent_run_id: idSchema.nullable(),
});
export type Run = z.infer<typeof runSchema>;
