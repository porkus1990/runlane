/**
 * Model choice `auto` (PLAN 6.8): an ordered rule table picks a tier, the tier names a model of
 * the run's executor. Model names come from `Executor.models()` of the built-in executors and from
 * what the runners report, both the rules and the models can be changed in the settings
 * (D-180 to D-184, D-345).
 */
import { z } from 'zod';
import {
  createExecutors,
  MAX_MODELS,
  type ModelInfo,
  type ReportedCapabilities,
} from '@werkbank/runner-core';
import { cardKindSchema, type Card } from '@werkbank/shared';
import type { AppContext } from '../context.ts';
import { createAgentSdkExecutor } from '../executors/agent-sdk.ts';

/** Own setting key; not part of the well-known keys in `packages/shared`. */
export const MODEL_AUTO_KEY = 'model_auto';
export const TIERS = ['small', 'default', 'strong'] as const;
export type Tier = (typeof TIERS)[number];

const ruleSchema = z.object({
  /** All given conditions must hold; a rule without conditions always matches. */
  kinds: z.array(cardKindSchema).optional(),
  label: z.string().trim().min(1).max(50).optional(),
  /** The card text (description and acceptance criteria) is longer than this. */
  min_chars: z.number().int().nonnegative().optional(),
  tier: z.enum(TIERS),
});
export type ModelRule = z.infer<typeof ruleSchema>;

const modelName = z.string().trim().max(100);
const executorModelsSchema = z
  .object({
    models: z.array(modelName.min(1)).max(MAX_MODELS),
    /** Empty: the executor's own default (no model is passed). */
    small: modelName,
    default: modelName,
    strong: modelName,
  })
  .refine((entry) => TIERS.every((tier) => !entry[tier] || entry.models.includes(entry[tier])), {
    message: 'Das Modell steht nicht in der Liste des Ausführers.',
  });
export type ExecutorModels = z.infer<typeof executorModelsSchema>;

/** What is stored; a missing part means the default. */
export const modelAutoSchema = z.object({
  rules: z.array(ruleSchema).max(50).optional(),
  executors: z.record(z.string().min(1).max(100), executorModelsSchema).optional(),
});
export type ModelAutoSettings = z.infer<typeof modelAutoSchema>;

/** The standard table of PLAN 6.8; the first matching rule wins, otherwise the default tier. */
export const DEFAULT_RULES: ModelRule[] = [
  { kinds: ['research', 'action'], tier: 'small' },
  { kinds: ['code'], label: 'gross', tier: 'strong' },
  { kinds: ['code'], min_chars: 2000, tier: 'strong' },
];

const builtin: Record<string, ModelInfo[]> = {};

/**
 * Asks the executors for their models, once at server start. Templates of CLI agents call their
 * program for that, so each list arrives on its own and nothing waits for a slow one.
 */
export function loadBuiltinModels(dataDir: string): Promise<unknown> {
  return Promise.all(
    // `agent-sdk` only exists in the server (AP 3.3), so it is not among the runner's executors.
    [...createExecutors({ dataDir }), createAgentSdkExecutor({ dataDir })].map(async (executor) => {
      const models = await executor.models().catch(() => []);
      builtin[executor.id] = models.filter((m) => m.id !== 'auto');
    }),
  );
}

/** Models of the server's own executors first, then those only a runner knows. */
function knownModels(ctx: AppContext, executor: string): ModelInfo[] {
  const reported = ctx.repos.runners
    .list()
    .flatMap((runner) => (runner.capabilities as ReportedCapabilities).models?.[executor] ?? []);
  const byId = new Map<string, ModelInfo>();
  for (const model of [...(builtin[executor] ?? []), ...reported]) {
    if (!byId.has(model.id)) byId.set(model.id, model);
  }
  return [...byId.values()].slice(0, MAX_MODELS);
}

/** The entry of an executor that was not changed in the settings. */
export function defaultEntry(ctx: AppContext, executor: string): ExecutorModels {
  const models = knownModels(ctx, executor);
  return {
    models: models.map((m) => m.id),
    small: models.find((m) => m.tier === 'small')?.id ?? '',
    default: '',
    strong: models.find((m) => m.tier === 'strong')?.id ?? '',
  };
}

export function storedSettings(ctx: AppContext): ModelAutoSettings {
  const stored = ctx.repos.settings.list().find((s) => s.key === MODEL_AUTO_KEY)?.value;
  const parsed = modelAutoSchema.safeParse(stored);
  return parsed.success ? parsed.data : {};
}

/** The effective rules and the models of every known executor. */
export function modelAutoConfig(ctx: AppContext) {
  const stored = storedSettings(ctx);
  const ids = new Set([
    ...Object.keys(builtin),
    ...ctx.repos.runners.list().flatMap((runner) => runner.capabilities.executors),
    ...Object.keys(stored.executors ?? {}),
  ]);
  return {
    rules: stored.rules ?? DEFAULT_RULES,
    executors: Object.fromEntries(
      [...ids].map((id) => [id, stored.executors?.[id] ?? defaultEntry(ctx, id)]),
    ),
  };
}

function matches(rule: ModelRule, card: Card): boolean {
  if (rule.kinds?.length && !rule.kinds.includes(card.kind)) return false;
  const label = rule.label?.toLowerCase();
  if (label && !card.labels.some((l) => l.toLowerCase() === label)) return false;
  return rule.min_chars === undefined || card.body.length + card.acceptance.length > rule.min_chars;
}

/** The model of a run set to `auto`; `null` leaves the choice to the executor. */
export function chooseModel(ctx: AppContext, card: Card, executor: string): string | null {
  const { rules, executors } = modelAutoConfig(ctx);
  const tier = rules.find((rule) => matches(rule, card))?.tier ?? 'default';
  const entry = executors[executor] ?? defaultEntry(ctx, executor);
  return entry[tier] || entry.default || null;
}
