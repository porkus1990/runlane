import { z } from 'zod';

export const automationPolicySchema = z.strictObject({
  version: z.number().int().nonnegative(),
  mode: z.enum(['off', 'observe', 'pr', 'auto']),
  paused: z.boolean(),
  goal: z.enum(['pr', 'merge', 'release']),
  budget_usd: z.number().min(0).max(100000).nullable(),
  max_children: z.number().int().min(0).max(10),
  executor: z.string().trim().min(1).max(100).nullable(),
  review: z.boolean(),
  /** Take the code cards of the ready column without a commission per card. Absent means yes. */
  pickup: z.boolean().optional(),
  handoff_digest: z.boolean().optional(),
  handoff_ci: z.boolean().optional(),
  suggest_missing: z.boolean().optional(),
  source_feedback: z.boolean().optional(),
  dual_cli: z.boolean().optional(),
  /** With the goal `merge`: green tests of the agent are enough, without checks of the host. */
  trust_tests: z.boolean().optional(),
  allow_sources: z.boolean(),
  repo_id: z.string().min(1).max(100).nullable(),
  branch: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
    .refine((v) => !v.includes('..')),
  paths: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(250)
        .refine((p) => !p.startsWith('/') && !p.includes('..') && !p.includes('\\')),
    )
    .max(50),
  valid_until: z.iso.datetime({ offset: true }).nullable(),
});
export type AutomationPolicy = z.infer<typeof automationPolicySchema>;
export const defaultAutomationPolicy: AutomationPolicy = {
  version: 0,
  mode: 'off',
  paused: false,
  goal: 'pr',
  budget_usd: null,
  max_children: 2,
  executor: null,
  review: false,
  allow_sources: false,
  repo_id: null,
  branch: 'main',
  paths: [],
  valid_until: null,
};
export type AutomationIntent = {
  series?: boolean;
  since?: string;
  not_before?: string;
  card_id: string;
  version: number;
  state:
    | 'waiting'
    | 'queued'
    | 'running'
    | 'decision'
    | 'review'
    | 'done'
    | 'paused'
    | 'revoked'
    | 'observed';
  reason: string;
  next_at: string | null;
  goal: AutomationPolicy['goal'];
  run_id: string | null;
  parent_id: string | null;
};
export const automationCommandSchema = z.strictObject({
  action: z.enum(['start', 'start_series', 'pause', 'resume', 'revoke', 'cancel', 'retry']),
  version: z.number().int().nonnegative(),
  policy_version: z.number().int().nonnegative(),
  operation_id: z.string().min(1).max(128),
  updated_at: z.string().optional(),
});
export type AutomationCommand = z.infer<typeof automationCommandSchema>;
