import {
  createRepositories,
  type BudgetHold,
  type PriceVersion,
  type Repositories,
} from '@runlane/db';
import {
  USD_MICROS,
  microsSchema,
  type Card,
  type CostPreview,
  type PriceVersionInput,
  type Project,
  type Run,
  type RunUsage,
  type Runner,
} from '@runlane/shared';
import { STRICT_COST_FIXTURE } from '@runlane/runner-core';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';

export const DEFAULT_MAX_COST_USD = 5;

export function dayKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);
}

const providers = new Map([
  ['agent-sdk', 'anthropic'],
  ['claude-code', 'anthropic'],
  ['codex-cli', 'openai'],
  ['gemini-cli', 'google'],
]);

function providerModel(executor: string, model: string | null) {
  const provider = providers.get(executor) ?? executor;
  return {
    provider,
    model: executor === 'fake' && (!model || model === 'auto') ? 'fixture' : model,
  };
}

/**
 * A run that only reports tokens (visible terminals) gets its cost from the price table (P4-8),
 * marked as estimated. Cached tokens count with the input rate, so this errs upwards.
 */
export function withEstimatedCost<T extends RunUsage | null | undefined>(
  repos: Repositories,
  run: Pick<Run, 'executor' | 'model'>,
  usage: T,
): T {
  if (!usage || (usage.cost_usd !== undefined && !usage.cost_estimated)) return usage;
  if (usage.input_tokens === undefined && usage.output_tokens === undefined) return usage;
  const input =
    (usage.input_tokens ?? 0) + (usage.cache_read_tokens ?? 0) + (usage.cache_write_tokens ?? 0);
  const { estimate_micros } = priceEstimate(
    repos,
    run.executor,
    run.model,
    input,
    usage.output_tokens ?? 0,
    0,
  );
  if (estimate_micros === null) return usage;
  return { ...usage, cost_usd: estimate_micros / USD_MICROS, cost_estimated: true };
}

/** New usage on top of the old one; a reported cost is never labelled as estimated. */
export function mergeUsage(old: RunUsage | null, next: RunUsage): RunUsage {
  const merged = { ...old, ...next };
  if (next.cost_usd !== undefined) delete merged.cost_estimated;
  return merged;
}

export function costBlocked(repos: Repositories, executor: string) {
  return repos.costs.isProviderBlocked(providers.get(executor) ?? executor);
}

function roundedUp(value: bigint, divisor: bigint) {
  const micros = Number((value + divisor - BigInt(1)) / divisor);
  return microsSchema.parse(micros);
}

export function storePrice(repos: Repositories, input: PriceVersionInput): PriceVersion {
  const normalized = {
    ...input,
    valid_from: new Date(input.valid_from).toISOString(),
    valid_until: input.valid_until ? new Date(input.valid_until).toISOString() : null,
    fx: input.fx && { ...input.fx, quoted_at: new Date(input.fx.quoted_at).toISOString() },
  };
  const existing = repos.costs.price(input.operation_id);
  if (existing && JSON.stringify(existing.source_price) === JSON.stringify(normalized))
    return existing;
  const convert = (value: number) =>
    normalized.fx
      ? roundedUp(BigInt(value) * BigInt(normalized.fx.usd_micros_per_eur), BigInt(USD_MICROS))
      : value;
  const next = existing
    ? undefined
    : repos.costs.addPrice({
        id: normalized.operation_id,
        provider: normalized.provider,
        model: normalized.model,
        units_per_rate: normalized.units_per_rate,
        input_rate_micros: convert(input.input_rate_micros),
        output_rate_micros: convert(input.output_rate_micros),
        tool_rate_micros: convert(input.tool_rate_micros),
        minimum_micros: convert(input.minimum_micros),
        valid_from: normalized.valid_from,
        valid_until: normalized.valid_until,
        currency: normalized.currency,
        source_price: normalized,
      });
  if (!next)
    throw new AppError(
      409,
      'costs.stale',
      'Diese Preisversion oder Gültigkeit ist bereits belegt.',
    );
  return next;
}

export function priceEstimate(
  repos: Repositories,
  executor: string,
  model: string | null,
  inputUnits?: number,
  outputUnits?: number,
  toolUnits?: number,
  now = new Date(),
) {
  const target = providerModel(executor, model);
  const rate =
    target.model && target.model !== 'auto'
      ? repos.costs.activePrice(target.provider, target.model, now.toISOString())
      : undefined;
  let estimate_micros: number | null = null;
  if (rate && inputUnits !== undefined && outputUnits !== undefined && toolUnits !== undefined) {
    const total =
      BigInt(inputUnits) * BigInt(rate.input_rate_micros) +
      BigInt(outputUnits) * BigInt(rate.output_rate_micros) +
      BigInt(toolUnits) * BigInt(rate.tool_rate_micros);
    estimate_micros = Math.max(rate.minimum_micros, roundedUp(total, BigInt(rate.units_per_rate)));
  }
  return {
    price_version_id: rate?.id ?? null,
    valid_until: rate?.valid_until ?? null,
    estimate_micros,
  };
}

function greaterThanSafeMicros(total: bigint) {
  return total > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(total);
}

export function costBalance(repos: Repositories, now: Date, project?: Project) {
  const zone = project?.defaults.budget_timezone ?? repos.settings.getValue('timezone');
  const formatDay = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
  const today = formatDay.format(now);
  const since = new Date(now.getTime() - 48 * 3_600_000).toISOString();
  const onDay = (timestamp: string | null) =>
    !!timestamp && formatDay.format(new Date(timestamp)) === today;
  const open = repos.costs.held(project?.id);
  const legacy = repos.costs
    .untrackedRunsSince(since, project?.id)
    .filter((run) => onDay(run.started_at));
  const charged = repos.costs
    .recent(since, project?.id)
    .filter(({ occurred_at }) => onDay(occurred_at));
  const held_micros = greaterThanSafeMicros(
    open.reduce(
      (total, hold) => total + BigInt(Math.max(0, hold.ceiling_micros - hold.charged_micros)),
      BigInt(0),
    ),
  );
  const charged_micros = greaterThanSafeMicros(
    charged.reduce((total, entry) => total + BigInt(entry.amount_micros), BigInt(0)) +
      legacy.reduce((total, run) => {
        const parsed = microsSchema.safeParse(Math.round((run.usage?.cost_usd ?? 0) * USD_MICROS));
        return parsed.success ? total + BigInt(parsed.data) : BigInt(Number.MAX_SAFE_INTEGER);
      }, BigInt(0)),
  );
  const budget = repos.settings.getValue('daily_budget_usd');
  const limit_micros = project
    ? (project.defaults.daily_budget_micros ?? null)
    : budget === null
      ? null
      : Math.min(Math.round(budget * USD_MICROS), Number.MAX_SAFE_INTEGER);
  return {
    held_micros,
    charged_micros,
    limit_micros,
    available_micros:
      limit_micros === null ? null : Math.max(0, limit_micros - charged_micros - held_micros),
    unknown_cost_runs:
      legacy.filter((run) => run.usage?.cost_usd == null).length +
      open.filter((hold) => hold.state === 'uncertain').length,
  };
}

export function costPreview(
  repos: Repositories,
  card: Card,
  project: Project,
  executor: string,
  model: string | null,
  units?: {
    input_units?: number | undefined;
    output_units?: number | undefined;
    tool_units?: number | undefined;
  },
  now = new Date(),
): CostPreview {
  const estimate = priceEstimate(
    repos,
    executor,
    model,
    units?.input_units,
    units?.output_units,
    units?.tool_units,
    now,
  );
  const strict = project.defaults.strict_budget === true;
  // Only the test fixture has fully locally bounded, simulated costs. CLI and SDK stop
  // budgets are observations of spending and cannot be treated as provider guarantees.
  const bounded = process.env.NODE_ENV === 'test' && executor === 'fake';
  const ceiling = microsSchema.safeParse(
    Math.round((card.agent_config.max_cost_usd ?? DEFAULT_MAX_COST_USD) * USD_MICROS),
  );
  const ceiling_micros =
    strict && estimate.price_version_id && bounded && ceiling.success ? ceiling.data : null;
  const balance = costBalance(repos, now, project);
  const workspace = strict ? costBalance(repos, now) : null;
  const available_micros =
    balance.available_micros === null
      ? (workspace?.available_micros ?? null)
      : Math.min(balance.available_micros, workspace?.available_micros ?? balance.available_micros);
  const minimum = estimate.price_version_id
    ? repos.costs.price(estimate.price_version_id)!.minimum_micros
    : 0;
  let reason: CostPreview['reason'] = null;
  if (costBlocked(repos, executor)) reason = 'blocked';
  else if (strict && (!bounded || !ceiling.success)) reason = 'unbounded';
  else if (!estimate.price_version_id) reason = 'unpriced';
  else if (
    card.agent_config.max_cost_usd !== undefined &&
    ceiling.success &&
    minimum > ceiling.data
  )
    reason = 'insufficient';
  else if (
    ceiling_micros !== null &&
    (minimum > ceiling_micros || (available_micros !== null && ceiling_micros > available_micros))
  )
    reason = 'insufficient';
  return {
    strict,
    ...estimate,
    ceiling_micros,
    reason,
    available_micros,
    held_micros: balance.held_micros,
    charged_micros: balance.charged_micros,
  };
}

export function rejectCost(reason: CostPreview['reason']): never {
  if (reason === 'insufficient')
    throw new AppError(
      422,
      'costs.insufficient',
      'Das verbleibende Budget reicht für die Reservierung nicht aus.',
    );
  if (reason === 'blocked')
    throw new AppError(
      422,
      'costs.blocked',
      'Der Anbieter ist wegen eines Abrechnungsvorfalls gesperrt.',
    );
  if (reason === 'unpriced')
    throw new AppError(422, 'costs.unpriced', 'Für das Modell ist kein gültiger Preis hinterlegt.');
  throw new AppError(
    422,
    'costs.unbounded',
    'Für diesen Ausführer gibt es keine verbindliche Kostenobergrenze.',
  );
}

/** Called inside the same immediate transaction that checks and claims the queued run. */
export function reserveCost(
  repos: Repositories,
  card: Card,
  project: Project,
  run: Run,
  runner: Runner,
  now: Date,
  expiresAt: string,
) {
  if (costBlocked(repos, run.executor)) rejectCost('blocked');
  if (!project.defaults.strict_budget) return undefined;
  if (runner.kind !== 'embedded' || !runner.capabilities.tools.includes(STRICT_COST_FIXTURE))
    rejectCost('unbounded');
  const preview = costPreview(repos, card, project, run.executor, run.model, undefined, now);
  if (preview.reason || preview.ceiling_micros === null || !preview.price_version_id)
    rejectCost(preview.reason);
  const existing = repos.costs.hold(run.id);
  if (existing) rejectCost('blocked');
  return repos.costs.addHold({
    project_id: project.id,
    run_id: run.id,
    attempt_id: run.id,
    price_version_id: preview.price_version_id,
    ceiling_micros: preview.ceiling_micros,
    state: 'held',
    expires_at: expiresAt,
  });
}

function incident(
  repos: Repositories,
  hold: BudgetHold,
  eventId: string,
  kind: 'overrun' | 'conflicting_receipt',
) {
  const provider = repos.costs.price(hold.price_version_id)!.provider;
  return !!repos.costs.addIncident({ provider, hold_id: hold.id, event_id: eventId, kind });
}

/** Provider/fixture totals are cumulative. The ledger records their incremental difference. */
export function recordCost(
  repos: Repositories,
  hold: BudgetHold,
  eventId: string,
  kind: 'usage' | 'final' | 'void',
  total: number,
  now: Date,
  correction?: 'owner-confirmed',
) {
  const previous = repos.costs.receipt(hold, eventId);
  if (previous) {
    return {
      incident:
        (previous.total_micros !== total || previous.kind !== kind) &&
        incident(repos, hold, eventId, 'conflicting_receipt'),
      warning: false,
      exhausted: false,
    };
  }
  const verifiedIncrease =
    correction === 'owner-confirmed' &&
    kind === 'final' &&
    hold.state === 'final' &&
    total > hold.charged_micros;
  if ((hold.state === 'final' || hold.state === 'void') && !verifiedIncrease) {
    return {
      incident:
        kind === 'final' &&
        total !== hold.charged_micros &&
        incident(repos, hold, eventId, 'conflicting_receipt'),
      warning: false,
      exhausted: false,
    };
  }
  if (kind === 'void' && (hold.state !== 'held' || total !== 0 || hold.charged_micros !== 0))
    throw new AppError(409, 'costs.stale', 'Die Reservierung wurde bereits verwendet.');
  if (kind === 'final' && total < hold.charged_micros) {
    repos.costs.updateHold(hold, { state: 'uncertain' });
    return {
      incident: incident(repos, hold, eventId, 'conflicting_receipt'),
      warning: false,
      exhausted: false,
    };
  }
  const charged_micros = Math.max(hold.charged_micros, total);
  repos.costs.addReceipt({
    hold_id: hold.id,
    event_id: eventId,
    kind,
    amount_micros: charged_micros - hold.charged_micros,
    total_micros: total,
    occurred_at: now.toISOString(),
  });
  repos.costs.updateHold(hold, {
    charged_micros,
    ...(kind === 'final' ? { state: 'final' } : kind === 'void' ? { state: 'void' } : {}),
  });
  const threshold = Math.ceil(hold.ceiling_micros * 0.8);
  return {
    incident: charged_micros > hold.ceiling_micros && incident(repos, hold, eventId, 'overrun'),
    warning: hold.charged_micros < threshold && charged_micros >= threshold,
    exhausted: kind === 'usage' && charged_micros >= hold.ceiling_micros,
  };
}

export function updateAttemptCost(
  ctx: AppContext,
  runId: string,
  eventId: string,
  kind: 'usage' | 'final',
  usd: number | undefined,
) {
  return ctx.db.transaction(
    (tx) => {
      const repos = createRepositories(tx);
      const hold = repos.costs.hold(runId);
      if (!hold || hold.state === 'held') return;
      if (usd === undefined) {
        if (kind === 'final' && hold.state === 'issued')
          repos.costs.updateHold(hold, { state: 'uncertain' });
        return;
      }
      const parsed = microsSchema.safeParse(Math.round(usd * USD_MICROS));
      if (!parsed.success) {
        if (hold.state === 'issued') repos.costs.updateHold(hold, { state: 'uncertain' });
        return {
          incident: incident(repos, hold, eventId, 'conflicting_receipt'),
          warning: false,
          exhausted: true,
        };
      }
      return recordCost(repos, hold, eventId, kind, parsed.data, new Date());
    },
    { behavior: 'immediate' },
  );
}

export function reconcileCosts(ctx: AppContext, now: Date) {
  ctx.db.transaction(
    (tx) => {
      const repos = createRepositories(tx);
      for (const hold of repos.costs.expired(now.toISOString())) {
        if (hold.state === 'held') recordCost(repos, hold, 'expired:unsent', 'void', 0, now);
        else repos.costs.updateHold(hold, { state: 'uncertain' });
      }
    },
    { behavior: 'immediate' },
  );
}
