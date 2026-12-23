/**
 * Protocol v1 as used on the wire: the shared messages plus local additions that should move into
 * `packages/shared` (see docs/handoff/2.2.md).
 */
import { z } from 'zod';
import {
  idSchema,
  runEpochSchema,
  runnerCapabilitiesSchema,
  runnerToServerSchema,
  serverToRunnerSchema,
} from '@runlane/shared';
import {
  terminalControlMessageSchema,
  terminalOutputMessageSchema,
  terminalStateMessageSchema,
} from './terminal/control.ts';

/** Where a run works; needed for `runs.workdir` and `runs.branch`. */
export const workspaceMessageSchema = z.object({
  type: z.literal('workspace'),
  run_id: idSchema,
  epoch: runEpochSchema.optional(),
  workdir: z.string(),
  branch: z.string().nullable(),
});

/** Confirms a stored `event` (`ref` = seq) or `finished`, so the runner can drop it. */
export const ackMessageSchema = z.object({
  type: z.literal('ack'),
  run_id: idSchema,
  ref: z.union([z.number().int().nonnegative(), z.enum(['workspace', 'finished'])]),
});

/**
 * The server no longer accepts reports of this run from this runner (its epoch is outdated, HL-2).
 * The runner stops the agent and keeps the work locally. Older runners get `cancel` instead.
 */
export const staleEpochMessageSchema = z.object({
  type: z.literal('stale_epoch'),
  run_id: idSchema,
  /** The epoch the server currently holds for the run. */
  epoch: runEpochSchema,
});

/** A git repository below the projects root of a runner (import of local folders). */
export const foundRepoSchema = z.object({
  name: z.string(),
  path: z.string(),
  origin: z.string().nullable(),
  default_branch: z.string(),
  last_commit_at: z.string().nullable(),
});
export type FoundRepo = z.infer<typeof foundRepoSchema>;

/** Server asks for the repositories; the runner answers with `scan_result`. */
export const scanMessageSchema = z.object({ type: z.literal('scan'), request_id: z.string() });
export const scanResultMessageSchema = z.object({
  type: z.literal('scan_result'),
  request_id: z.string(),
  root: z.string().nullable(),
  repos: z.array(foundRepoSchema),
  /** `not_configured` or the reason the folder could not be read. */
  error: z.string().nullable(),
});

/** Limits of the reported model lists; the runner trims to them so `hello` is never rejected. */
export const MAX_MODELS = 500;
export const MAX_MODEL_NAME = 100;

const reportedModelSchema = z.object({
  id: z.string().min(1).max(MAX_MODEL_NAME),
  label: z.string().max(MAX_MODEL_NAME),
  tier: z.enum(['small', 'strong']).optional(),
  tools: z.array(z.string().min(1).max(MAX_MODEL_NAME)).max(25).optional(),
  context_bytes: z.number().int().positive().optional(),
  data_classes: z
    .array(z.enum(['standard', 'restricted']))
    .max(2)
    .optional(),
});

/** `runnerCapabilities` plus the models per executor; runners before this send none. */
export const reportedCapabilitiesSchema = runnerCapabilitiesSchema.extend({
  models: z.record(z.string(), z.array(reportedModelSchema).max(MAX_MODELS)).optional(),
});
export type ReportedCapabilities = z.infer<typeof reportedCapabilitiesSchema>;

const helloSchema = runnerToServerSchema.options[0].extend({
  capabilities: reportedCapabilitiesSchema,
});

export const wireToServerSchema = z.union([
  // Before the shared schema, which would drop `capabilities.models`.
  helloSchema,
  runnerToServerSchema,
  workspaceMessageSchema,
  scanResultMessageSchema,
  z.object({
    type: z.literal('example_result'),
    request_id: z.uuid(),
    reason: z.enum(['ok', 'git', 'failed']),
  }),
  terminalOutputMessageSchema,
  terminalStateMessageSchema,
]);
export type WireToServer = z.infer<typeof wireToServerSchema>;
export const wireToRunnerSchema = z.union([
  serverToRunnerSchema,
  ackMessageSchema,
  terminalControlMessageSchema,
  scanMessageSchema,
  z.object({ type: z.literal('example'), request_id: z.uuid() }),
  staleEpochMessageSchema,
]);
export type WireToRunner = z.infer<typeof wireToRunnerSchema>;

export type Message<T extends { type: string }, K extends T['type']> = Extract<T, { type: K }>;

/** Path of the WebSocket endpoint on the server. */
export const RUNNER_WS_PATH = '/api/runners/ws';
/** A runner that is silent this long is lost (PLAN 5.6). */
export const RUNNER_LOST_AFTER_MS = 90_000;
export const HEARTBEAT_INTERVAL_MS = 15_000;
/** A runner that lost the server for this long ends its agents itself (HL-2): lease window + 30 s. */
export const RUNNER_SELF_FENCE_AFTER_MS = RUNNER_LOST_AFTER_MS + 30_000;
/** Largest WebSocket message either side accepts. */
export const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
