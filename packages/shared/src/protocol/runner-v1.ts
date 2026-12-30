/** Runner protocol v1 (PLAN 6.1): JSON messages over WebSocket, also used in-process. */
import { z } from 'zod';
import { ATTACHMENT_LIMITS, runAttachmentSchema } from '../attachments.ts';
import { idSchema, jsonRecordSchema } from '../common.ts';
import { cardSchema } from '../entities/card.ts';
import { projectRepoSchema } from '../entities/project-repo.ts';
import { executionProfileSchema, projectSchema } from '../entities/project.ts';
import { runEventDataSchema } from '../entities/run-event.ts';
import { runResultSchema, runSchema, runUsageSchema } from '../entities/run.ts';
import { runnerCapabilitiesSchema, runnerLimitsSchema } from '../entities/runner.ts';

export const RUNNER_PROTOCOL_VERSION = 1;

/**
 * Fencing epoch of a run (HL-2): the server raises it with every assignment and when it gives the
 * run up. Additive and optional, so older runners keep working (see `docs/enterprise.md`).
 */
export const runEpochSchema = z.number().int().nonnegative();

export const runnerToServerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    protocol_version: z.literal(RUNNER_PROTOCOL_VERSION),
    /** Version of the runner program. */
    version: z.string(),
    capabilities: runnerCapabilitiesSchema,
    limits: runnerLimitsSchema,
    /** Runs still active after a reconnect; the server reconciles them. */
    running_runs: z.array(idSchema),
    /** Epoch per run of `running_runs` as received with the assignment (HL-2). */
    run_epochs: z.record(idSchema, runEpochSchema).optional(),
  }),
  z.object({
    type: z.literal('heartbeat'),
    storage: runnerCapabilitiesSchema.shape.storage,
    running_runs: z.array(idSchema),
    run_epochs: z.record(idSchema, runEpochSchema).optional(),
  }),
  z.object({ type: z.literal('claim') }),
  z.object({
    type: z.literal('event'),
    run_id: idSchema,
    seq: z.number().int().nonnegative(),
    epoch: runEpochSchema.optional(),
    event: runEventDataSchema,
  }),
  /** Announces an artifact; the content is uploaded over HTTP. */
  z.object({
    type: z.literal('artifact'),
    run_id: idSchema,
    epoch: runEpochSchema.optional(),
    name: z.string().min(1),
    sha256: z.string().length(64),
  }),
  z.object({
    type: z.literal('finished'),
    run_id: idSchema,
    epoch: runEpochSchema.optional(),
    status: z.enum(['succeeded', 'failed', 'cancelled', 'timed_out']),
    exit_reason: z.string().nullable(),
    /** How far the run got (additive; older runners omit it). */
    phase: z.enum(['prepare', 'agent', 'publish']).optional(),
    /** With `exit_reason` `usage_limit`: when the provider's limit resets. */
    retry_at: z.iso.datetime().optional(),
    result: runResultSchema.nullable(),
    usage: runUsageSchema.nullable(),
    session_ref: z.string().nullable(),
  }),
]);
export type RunnerToServer = z.infer<typeof runnerToServerSchema>;

export const serverToRunnerSchema = z.discriminatedUnion('type', [
  /** Answer to `hello`. */
  z.object({
    type: z.literal('welcome'),
    runner_id: idSchema,
    /** How long the server keeps runs of a silent runner (additive; older servers omit it). */
    lost_grace_ms: z.number().int().positive().optional(),
  }),
  /** E.g. incompatible protocol version; the server closes the connection afterwards. */
  z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
  z.object({
    type: z.literal('assign'),
    run: runSchema,
    /** Fencing epoch of this assignment; the runner sends it back with everything it reports. */
    epoch: runEpochSchema.optional(),
    card: cardSchema,
    project: projectSchema,
    execution_profile: executionProfileSchema.optional(),
    /** Rework (P4-7): merge the current target branch into the card's branch before the agent. */
    merge_base: z.boolean().optional(),
    /** Files of the card for the work folder (additive; older runners ignore them). */
    attachments: z.array(runAttachmentSchema).max(ATTACHMENT_LIMITS.perCard).optional(),
    repo: projectRepoSchema.nullable(),
    prompt: z.string(),
    /** Address of the web app for people; the runner may reach the server under another one. */
    public_url: z.url().optional(),
    mcp_config: jsonRecordSchema.nullable(),
    /** Environment variables with the secrets this run needs, nothing else. */
    secrets: z.record(z.string(), z.string()),
    limits: z.object({
      max_runtime_min: z.number().positive(),
      max_cost_usd: z.number().positive().nullable(),
      strict_cost_micros: z.number().int().nonnegative().optional(),
      /** HL-4; older servers omit them, older runners ignore them. */
      max_turns: z.number().int().positive().nullable().optional(),
      max_tokens: z.number().int().positive().nullable().optional(),
    }),
  }),
  z.object({ type: z.literal('cancel'), run_id: idSchema }),
  /** Cards that have been done for a day: their worktrees can go (changes are kept). */
  z.object({
    type: z.literal('retire'),
    cards: z.array(z.object({ slug: z.string(), number: z.number().int().positive() })).max(1000),
  }),
  z.object({ type: z.literal('input'), run_id: idSchema, text: z.string() }),
  z.object({
    type: z.literal('approval'),
    run_id: idSchema,
    approval_id: idSchema,
    decision: z.enum(['approved', 'rejected', 'expired']),
    note: z.string().nullable(),
  }),
  z.object({ type: z.literal('config'), settings: jsonRecordSchema }),
]);
export type ServerToRunner = z.infer<typeof serverToRunnerSchema>;
