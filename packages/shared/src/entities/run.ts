import { z } from 'zod';
import { baseShape, idSchema, timestampSchema } from '../common.ts';

import { RUN_STATUSES } from '../run-status.ts';
export * from '../run-status.ts';

export const runStatusSchema = z.enum(RUN_STATUSES);

export const runUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative().optional(),
  cache_read_tokens: z.number().int().nonnegative().optional(),
  cache_write_tokens: z.number().int().nonnegative().optional(),
  cost_usd: z.number().nonnegative().optional(),
  /** `cost_usd` was computed from the tokens and the price table, not reported (P4-8). */
  cost_estimated: z.boolean().optional(),
  /** Agent turns so far (HL-4); only reported by executors that know it. */
  turns: z.number().int().nonnegative().optional(),
  duration_ms: z.number().int().nonnegative().optional(),
});
export type RunUsage = z.infer<typeof runUsageSchema>;

export const reviewFindingSchema = z.object({
  severity: z.enum(['blocker', 'major', 'minor']),
  file: z.string().max(1000),
  line: z.number().int().positive().optional(),
  title: z.string().max(300),
  detail: z.string().max(4000),
});
export type ReviewFinding = z.infer<typeof reviewFindingSchema>;

export const criterionResultSchema = z.object({
  /** Position of the criterion in the card, starting at 1; alternatively its `text`. */
  index: z.number().int().positive().optional(),
  text: z.string().max(2000).optional(),
  status: z.enum(['met', 'not_met', 'unclear']),
  evidence: z.string().max(2000).optional(),
});
export type CriterionResult = z.infer<typeof criterionResultSchema>;

/** A pull request named in the card that the server merges or closes for the agent. */
export const pullStepSchema = z.object({
  number: z.number().int().positive(),
  action: z.enum(['merge', 'close']),
  /** `owner/name`; needed only if the project has several repositories. */
  repo: z.string().max(300).optional(),
});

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
  /** Set by the runner: the code run left nothing on the branch. */
  no_changes: z.boolean().optional(),
  tests: z
    .object({ command: z.string(), passed: z.boolean(), output: z.string().optional() })
    .optional(),
  open_points: z.array(z.string()).optional(),
  /**
   * Set by the runner and the server only: which of `summary` and `open_points` Runlane wrote
   * itself, so that a view can translate them.
   */
  system_texts: z
    .array(
      z.object({
        message: z.string(),
        code: z.string().max(80),
        params: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(60)
    .optional()
    .catch(undefined),
  pull_requests: z.array(pullStepSchema).max(50).optional(),
  /** Result of a review run (P4-5). */
  findings: z.array(reviewFindingSchema).max(100).optional(),
  /** Answers to the card's acceptance criteria (P4-6). */
  criteria: z.array(criterionResultSchema).max(100).optional(),
  /** Result of a run that only proposes criteria. */
  suggested_criteria: z.array(z.string().max(2000)).max(30).optional(),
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
  /** Fencing epoch (HL-2); older rows and fixtures have none. */
  epoch: z.number().int().nonnegative().optional(),
  /** Earliest start of a queued run (backoff of an automatic retry, HL-7). */
  not_before: z.string().nullable().optional(),
});
export type Run = z.infer<typeof runSchema>;
