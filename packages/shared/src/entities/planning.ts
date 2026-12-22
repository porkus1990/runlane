import { z } from 'zod';
import { idSchema, timestampSchema } from '../common.ts';

const text = (max: number) => z.string().trim().min(1).max(max);
const revision = z.number().int().positive();
const stepKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/);
const resultPath = z
  .string()
  .max(240)
  .regex(/^[\w .-]+(?:\/[\w .-]+)*$/)
  .refine((path) => path.split('/').every((part) => part.trim() && !['.', '..'].includes(part)));

export const KNOWLEDGE_TYPES = [
  'architecture',
  'coding',
  'business',
  'design',
  'incidents',
  'debt',
  'requirements',
  'conversation',
] as const;
export const knowledgeContentSchema = z
  .strictObject({
    type: z.enum(KNOWLEDGE_TYPES),
    title: text(200),
    text: text(24_000),
    source: z.strictObject({
      type: z.enum(['manual', 'import', 'conversation']),
      reference: text(500),
    }),
    valid_from: timestampSchema.nullable().default(null),
    valid_until: timestampSchema.nullable().default(null),
    visibility: z.enum(['project', 'leads']).default('project'),
    mandatory: z.boolean().default(false),
  })
  .refine(
    (value) => !value.valid_from || !value.valid_until || value.valid_from < value.valid_until,
  )
  .refine((value) => !value.mandatory || value.visibility === 'project');
export type KnowledgeContent = z.output<typeof knowledgeContentSchema>;
export interface KnowledgeVersion {
  id: string;
  entry_id: string;
  project_id: string;
  version: number;
  content: KnowledgeContent;
  status: 'unverified' | 'confirmed' | 'archived';
  actor: string;
  created_at: string;
}

export const operationIdSchema = text(100);
export const knowledgeActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'),
    operation_id: operationIdSchema,
    content: knowledgeContentSchema,
  }),
  z.strictObject({
    action: z.literal('replace'),
    operation_id: operationIdSchema,
    entry_id: idSchema,
    base_version: revision,
    content: knowledgeContentSchema,
  }),
  z.strictObject({
    action: z.literal('confirm'),
    operation_id: operationIdSchema,
    entry_id: idSchema,
    base_version: revision,
  }),
  z.strictObject({
    action: z.literal('archive'),
    operation_id: operationIdSchema,
    entry_id: idSchema,
    base_version: revision,
  }),
]);

export const planReferenceSchema = z.strictObject({ entry_id: idSchema, version: revision });
export type PlanReference = z.infer<typeof planReferenceSchema>;

const units = z
  .strictObject({
    min: z.number().int().min(0).max(10_000_000),
    max: z.number().int().min(0).max(10_000_000),
  })
  .refine(({ min, max }) => min <= max);
export const planStepSchema = z.strictObject({
  key: stepKey,
  title: text(300),
  description: text(4000),
  role: z.enum(['developer', 'reviewer', 'tester', 'designer', 'planner']),
  work_area: z.enum(['frontend', 'backend']).optional(),
  required_tools: z.array(text(100)).max(25).optional(),
  executor: text(100),
  model: text(100),
  phase: z.enum(['planning', 'implementation', 'testing', 'review']),
  estimate: z.strictObject({
    minutes: z.number().int().positive().max(100_000),
    attempts: z.number().int().min(1).max(20),
    input_units: units.nullable(),
    output_units: units.nullable(),
    tool_units: units.nullable().default(null),
  }),
  criteria: z.array(text(1000)).min(1).max(10),
  check_command: text(500),
  paths: z.array(text(240)).max(25),
  required_artifacts: z.array(resultPath).max(10).optional(),
});
export type PlanStep = z.infer<typeof planStepSchema>;
export const planEdgeSchema = z.strictObject({ predecessor: stepKey, successor: stepKey });
export type PlanEdge = z.infer<typeof planEdgeSchema>;

export const planDraftSchema = z.strictObject({
  request: text(24_000),
  steps: z.array(planStepSchema).min(1).max(100),
  edges: z.array(planEdgeSchema).max(5000),
  context_refs: z.array(planReferenceSchema).max(50).default([]),
  risks: z.array(text(1000)).max(25).default([]),
  questions: z.array(text(1000)).max(25).default([]),
  parallelism: z.number().int().positive().max(100).nullable().default(null),
  requirements: z
    .array(
      z
        .strictObject({
          requirement: text(1000),
          steps: z.array(stepKey).max(100),
          question: text(1000).nullable(),
        })
        .refine((value) => value.steps.length > 0 || value.question !== null),
    )
    .max(100)
    .default([]),
});
export type PlanDraft = z.output<typeof planDraftSchema>;
export const planCreateSchema = z.strictObject({
  operation_id: operationIdSchema,
  source_card_id: idSchema.nullable().default(null),
  draft: planDraftSchema,
});
export const planReviseSchema = z.strictObject({
  operation_id: operationIdSchema,
  base_revision: revision,
  draft: planDraftSchema,
});
export const planDecisionSchema = z.strictObject({
  operation_id: operationIdSchema,
  revision,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
export const planDispatchSchema = z.strictObject({
  operation_id: operationIdSchema,
  revision,
  step: stepKey,
  runner_id: idSchema,
});
export const planAcceptSchema = z.strictObject({
  operation_id: operationIdSchema,
  revision,
  step: stepKey,
  run_id: idSchema,
  expected_handoff: z.number().int().nonnegative().optional(),
  handoff: z
    .strictObject({
      version: z.discriminatedUnion('type', [
        z.strictObject({
          type: z.literal('commit'),
          base_sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
          head_sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
        }),
        z.strictObject({ type: z.literal('source'), source_version: text(300) }),
      ]),
      changed_paths: z.array(resultPath).max(50),
      criteria: z.array(z.strictObject({ criterion: text(1000), evidence: text(1000) })).max(10),
      tests: z
        .array(z.strictObject({ command: text(500), exit_code: z.number().int().min(0).max(255) }))
        .min(1)
        .max(10),
      artifacts: z
        .array(
          z.strictObject({
            path: resultPath,
            content: z
              .string()
              .min(1)
              .max(8000)
              .refine((content) => Boolean(content.trim())),
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
          }),
        )
        .min(1)
        .max(10),
      questions: z.array(text(1000)).max(20),
      risks: z.array(text(1000)).max(20),
    })
    .optional(),
});
export type PlanHandoffEvidence = NonNullable<z.output<typeof planAcceptSchema>['handoff']>;
export const planHandoffRevokeSchema = z.strictObject({
  operation_id: operationIdSchema,
  revision,
  step: stepKey,
  expected_handoff: revision,
});
export interface PlanHandoffInput {
  id: string;
  version: number;
}
export interface PlanHandoffSummary extends PlanHandoffInput {
  released_at: string;
  published: boolean;
  revoked: boolean;
}
export const planPauseSchema = z.strictObject({
  operation_id: operationIdSchema,
  revision,
  paused: z.boolean(),
});

export interface ProjectPlan {
  id: string;
  project_id: string;
  source_card_id: string | null;
  current_revision: number;
  state: 'draft' | 'approved' | 'started';
  created_at: string;
}
export interface PlanRevision {
  id: string;
  revision: number;
  draft: PlanDraft;
  resolved_refs: PlanReference[];
  price_version: string[];
  approval_digest: string | null;
  approved_by: string | null;
  created_at: string;
}

export interface PlanQuote {
  lines: {
    key: string;
    phase: PlanStep['phase'];
    price_version: string | null;
    valid_until: string | null;
    min_micros: number | null;
    max_micros: number | null;
    reason: string | null;
  }[];
  phase_costs: {
    phase: PlanStep['phase'];
    min_micros: number | null;
    max_micros: number | null;
  }[];
  price_version: string[];
  min_micros: number | null;
  max_micros: number | null;
  critical_minutes: number;
  work_minutes: number;
  parallel_lower_bound: number | null;
  order: string[];
}
