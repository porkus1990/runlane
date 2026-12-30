import { z } from 'zod';
import { baseShape, idSchema, timestampSchema } from '../common.ts';

export const RUNNER_KINDS = ['embedded', 'remote', 'cloud'] as const;
export const RUNNER_STATUSES = ['online', 'offline', 'busy'] as const;

export const runnerCapabilitiesSchema = z.object({
  executors: z.array(z.string()),
  os: z.string(),
  /** Available programs, e.g. `git`, `gh`, `herdr`, `tmux`, `docker`, `flutter`. */
  tools: z.array(z.string()),
  labels: z.array(z.string()),
  /** Sign-in as observed on the runner. Older runners may omit this. */
  storage: z
    .object({
      free_bytes: z.number().int().nonnegative().nullable(),
      min_bytes: z.number().int().nonnegative(),
    })
    .optional(),
  agent_auth: z.record(z.string(), z.enum(['ready', 'missing', 'unknown'])).optional(),
  execution: z
    .object({
      revision: z.literal(1),
      isolation: z.enum(['none', 'container', 'ephemeral_vm']),
      no_shell: z.array(z.string()),
    })
    .optional(),
});
export type RunnerCapabilities = z.infer<typeof runnerCapabilitiesSchema>;

export const runnerLimitsSchema = z.object({
  max_parallel: z.number().int().positive(),
  /** Semaphores, e.g. `{ "flutter-build": 1 }`. */
  resources: z.record(z.string(), z.number().int().positive()),
});
export type RunnerLimits = z.infer<typeof runnerLimitsSchema>;

export const runnerSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  kind: z.enum(RUNNER_KINDS),
  token_id: idSchema.nullable(),
  capabilities: runnerCapabilitiesSchema,
  limits: runnerLimitsSchema,
  status: z.enum(RUNNER_STATUSES),
  last_seen_at: timestampSchema.nullable(),
  version: z.string().nullable(),
});
export type Runner = z.infer<typeof runnerSchema>;
