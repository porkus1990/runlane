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
} from '@runlane/runner-core';
import {
  cardKindSchema,
  type Card,
  type CostPreview,
  type Project,
  type Runner,
} from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { createAgentSdkExecutor } from '../executors/agent-sdk.ts';
import { costBlocked, costPreview } from './costs.ts';

/** Own setting key; not part of the well-known keys in `packages/shared`. */
export const MODEL_AUTO_KEY = 'model_auto';
export const TIERS = ['small', 'default', 'strong'] as const;
export type Tier = (typeof TIERS)[number];

const ruleSchema = z.strictObject({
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
  .strictObject({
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
export const modelAutoSchema = z.strictObject({
  rules: z.array(ruleSchema).max(50).optional(),
  executors: z.record(z.string().min(1).max(100), executorModelsSchema).optional(),
  task_ranking: z.boolean().optional(),
});
export type ModelAutoSettings = z.infer<typeof modelAutoSchema>;

/** The standard table of PLAN 6.8; the first matching rule wins, otherwise the default tier. */
export const DEFAULT_RULES: ModelRule[] = [
  { kinds: ['research', 'action'], tier: 'small' },
  { kinds: ['code'], label: 'gross', tier: 'strong' },
  { kinds: ['code'], min_chars: 2000, tier: 'strong' },
];

/**
 * The model `auto` takes when no rule names a tier. Without it the first model of a runner's list would win, for Claude
 * the most expensive one. Kept here and not in the reported lists: older servers and runners do not know such a tier.
 */
const STANDARD_MODELS: Record<string, string> = { 'claude-code': 'sonnet', 'agent-sdk': 'sonnet' };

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
  const runnerModels = ctx.repos.runners
    .list()
    .flatMap((runner) => reported(runner, executor) ?? []);
  const byId = new Map<string, ModelInfo>();
  for (const model of [...(builtin[executor] ?? []), ...runnerModels]) {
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
    default: models.find((m) => m.id === STANDARD_MODELS[executor])?.id ?? '',
    strong: models.find((m) => m.tier === 'strong')?.id ?? '',
  };
}

export function storedSettings(ctx: AppContext): ModelAutoSettings {
  const stored = ctx.repos.settings.findByKey(MODEL_AUTO_KEY)?.value;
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
    task_ranking: stored.task_ranking ?? true,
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

type Selection = NonNullable<CostPreview['model_selection']>;
export type ModelChoice = { selection: Selection; cost: CostPreview };

const reported = (runner: Runner, executor: string) =>
  (runner.capabilities as ReportedCapabilities).models?.[executor]?.filter(
    ({ id }) => id && id !== 'auto',
  );

export function modelFits(
  ctx: AppContext,
  card: Card,
  project: Project,
  executor: string,
  model: string | null,
  runner?: Runner,
  contextBytes = 0,
): boolean {
  const catalog = runner && reported(runner, executor);
  const info = (catalog?.length ? catalog : builtin[executor])?.find((item) => item.id === model);
  if (catalog?.length && !info) return false;
  if (
    model &&
    !info &&
    ctx.repos.runners
      .list()
      .some((host) => reported(host, executor)?.some(({ id }) => id === model))
  )
    return false;
  const requirements = card.agent_config.model_requirements;
  if (requirements?.tools?.some((tool) => !info?.tools?.includes(tool))) return false;
  const dataClass = project.defaults.model_data_class ?? 'standard';
  if (info?.data_classes && !info.data_classes.includes(dataClass)) return false;
  if (dataClass === 'restricted' && (runner?.kind !== 'embedded' || !info?.data_classes))
    return false;
  const minimum = requirements?.context_bytes;
  if (minimum !== undefined && info?.context_bytes === undefined) return false;
  return (
    info?.context_bytes === undefined || Math.max(minimum ?? 0, contextBytes) <= info.context_bytes
  );
}

/** Project-approved hosts are supplied by the same matcher that dispatch uses. */
export function chooseModel(
  ctx: AppContext,
  card: Card,
  project: Project,
  executor: string,
  requested: string | null,
  hosts: Runner[],
  allowUnconnected: boolean,
  contextBytes: number,
  units?: Parameters<typeof costPreview>[5],
): ModelChoice {
  const settings = storedSettings(ctx);
  const labels = card.labels.map((label) => label.toLowerCase());
  const hasLabel = (...names: string[]) => names.some((name) => labels.includes(name));
  const independent_review =
    hasLabel('security', 'sicherheit', 'sicherheitsänderung') ||
    /\b(security|sicherheitsänderung|sicherheitslücke)\b/i.test(card.title);
  const rules = settings.rules ?? DEFAULT_RULES;
  const ruleIndex = rules.findIndex((rule) => matches(rule, card));
  let rule: Selection['rule'] = 'default';
  let tier: Tier | null = 'default';
  if (requested !== 'auto') {
    rule = 'manual';
    tier = null;
  } else if (ruleIndex >= 0) {
    rule = 'configured';
    tier = rules[ruleIndex]!.tier;
  } else if (settings.task_ranking !== false) {
    if (
      independent_review ||
      hasLabel('complex', 'komplex', 'architecture', 'architektur') ||
      /\b(architecture|architektur|complex bug|komplexer fehler)\b/i.test(card.title)
    ) {
      rule = 'complex';
      tier = 'strong';
    } else if (
      hasLabel('docs', 'documentation', 'dokumentation') ||
      /\b(readme|docs|documentation|dokumentation)\b/i.test(card.title)
    ) {
      rule = 'documentation';
      tier = 'small';
    } else if (
      hasLabel('style', 'styles', 'css') ||
      /\b(css|styles?|stylesheet)\b/i.test(card.title)
    ) {
      rule = 'style';
      tier = 'small';
    }
  }

  const configured = settings.executors?.[executor];
  const catalogs = hosts.flatMap((host) => reported(host, executor) ?? []);
  const available = catalogs.length ? catalogs : (builtin[executor] ?? []);
  const standard = configured
    ? configured.default
    : available.find(({ id }) => id === STANDARD_MODELS[executor])?.id;
  const preferred =
    tier &&
    (tier === 'default'
      ? standard
      : configured
        ? configured[tier]
        : available.find((item) => item.tier === tier)?.id);
  const untiered = available.filter(({ tier: modelTier }) => !modelTier);
  const hasExecutorDefault =
    hosts.some((host) => !reported(host, executor)?.length) || allowUnconnected;
  const ids = [
    ...new Set<string | null>([
      ...(preferred ? [preferred] : []),
      ...(standard ? [standard] : []),
      ...(hasExecutorDefault ? [null] : []),
      // Beside a standard model, one without a tier is a special choice (Fable): only as the last resort.
      ...(standard ? [] : untiered.map(({ id }) => id)),
      ...available.filter(({ tier: modelTier }) => modelTier).map(({ id }) => id),
      ...untiered.map(({ id }) => id),
      ...(configured?.models ?? []),
    ]),
  ];
  const fits = (id: string | null) =>
    id !== 'auto' &&
    (hosts.some((host) => modelFits(ctx, card, project, executor, id, host, contextBytes)) ||
      (allowUnconnected && modelFits(ctx, card, project, executor, id, undefined, contextBytes)));
  const candidates = ids.filter(fits);
  const quote = (model: string | null) =>
    costPreview(ctx.repos, card, project, executor, model, units);
  const permits = (cost: CostPreview) =>
    cost.reason !== 'blocked' && (cost.strict ? !cost.reason : cost.reason !== 'insufficient');
  const alternatives = costBlocked(ctx.repos, executor)
    ? []
    : project.defaults.strict_budget || card.agent_config.max_cost_usd !== undefined
      ? candidates.filter((model) => permits(quote(model)))
      : candidates;
  const model = requested === 'auto' ? (alternatives[0] ?? null) : requested;
  const cost = quote(
    requested === 'auto' && alternatives.length === 0
      ? (candidates[0] ?? preferred ?? null)
      : model,
  );
  return {
    selection: {
      executor,
      model,
      rule,
      rule_index: rule === 'configured' ? ruleIndex + 1 : null,
      tier,
      alternatives: alternatives.filter(
        (candidate): candidate is string => candidate !== null && candidate !== model,
      ),
      independent_review,
      blocked: (requested === 'auto' ? alternatives.length === 0 : !fits(model)) || !permits(cost),
    },
    cost,
  };
}
