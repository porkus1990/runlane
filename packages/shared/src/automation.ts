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
  /** The owner put the card aside: nothing starts by itself until it is taken up again. */
  held?: boolean;
  /** The owner or an event asked for one more run, on the branch and session of the last one. */
  resume?: { text: string; person?: boolean };
  /** The task was edited while a run was open: exactly one follow-up run. */
  edited?: boolean;
  /** The state the card was last moved for. */
  placed?: string;
  /** Who changed the task, if it was not the owner. */
  changed_by?: string;
};
export const automationCommandSchema = z.strictObject({
  action: z.enum([
    'start',
    'start_series',
    'pause',
    'resume',
    'revoke',
    'cancel',
    'retry',
    'continue',
    'complete',
    'let_decide',
  ]),
  /** `continue`: what the owner wants to add. */
  text: z.string().trim().max(20_000).optional(),
  /** `complete`: the owner saw that a run is open or the pull request is not merged. */
  confirm: z.boolean().optional(),
  version: z.number().int().nonnegative(),
  policy_version: z.number().int().nonnegative(),
  operation_id: z.string().min(1).max(128),
  updated_at: z.string().optional(),
});
export type AutomationCommand = z.infer<typeof automationCommandSchema>;
