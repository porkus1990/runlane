/** Runner protocol v1 (PLAN 6.1): JSON messages over WebSocket, also used in-process. */
import { z } from 'zod';
import { idSchema, jsonRecordSchema } from '../common.ts';
import { cardSchema } from '../entities/card.ts';
import { projectRepoSchema } from '../entities/project-repo.ts';
import { executionProfileSchema, projectSchema } from '../entities/project.ts';
import { runEventDataSchema } from '../entities/run-event.ts';
import { runResultSchema, runSchema, runUsageSchema } from '../entities/run.ts';
import { runnerCapabilitiesSchema, runnerLimitsSchema } from '../entities/runner.ts';

export const RUNNER_PROTOCOL_VERSION = 1;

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
  }),
  z.object({ type: z.literal('heartbeat'), running_runs: z.array(idSchema) }),
  z.object({ type: z.literal('claim') }),
  z.object({
    type: z.literal('event'),
    run_id: idSchema,
    seq: z.number().int().nonnegative(),
    event: runEventDataSchema,
  }),
  /** Announces an artifact; the content is uploaded over HTTP. */
  z.object({
    type: z.literal('artifact'),
    run_id: idSchema,
    name: z.string().min(1),
    sha256: z.string().length(64),
  }),
  z.object({
    type: z.literal('finished'),
    run_id: idSchema,
    status: z.enum(['succeeded', 'failed', 'cancelled', 'timed_out']),
    exit_reason: z.string().nullable(),
    result: runResultSchema.nullable(),
    usage: runUsageSchema.nullable(),
    session_ref: z.string().nullable(),
  }),
]);
export type RunnerToServer = z.infer<typeof runnerToServerSchema>;

export const serverToRunnerSchema = z.discriminatedUnion('type', [
  /** Answer to `hello`. */
  z.object({ type: z.literal('welcome'), runner_id: idSchema }),
  /** E.g. incompatible protocol version; the server closes the connection afterwards. */
  z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
  z.object({
    type: z.literal('assign'),
    run: runSchema,
    card: cardSchema,
    project: projectSchema,
    execution_profile: executionProfileSchema.optional(),
    repo: projectRepoSchema.nullable(),
    prompt: z.string(),
    mcp_config: jsonRecordSchema.nullable(),
    /** Environment variables with the secrets this run needs, nothing else. */
    secrets: z.record(z.string(), z.string()),
    limits: z.object({
      max_runtime_min: z.number().positive(),
      max_cost_usd: z.number().positive().nullable(),
      strict_cost_micros: z.number().int().nonnegative().optional(),
    }),
  }),
  z.object({ type: z.literal('cancel'), run_id: idSchema }),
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
