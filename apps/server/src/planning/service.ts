import { createHash } from 'node:crypto';
import { ZodError } from 'zod';
import { createRepositories, type Repositories } from '@werkbank/db';
import type {
  CardCreate,
  PlanDraft,
  PlanQuote,
  PlanRevision,
  PlanStep,
  Project,
  ProjectPlan,
} from '@werkbank/shared';
import { READ_ONLY_FIELD } from '@werkbank/runner-core';
import { storeCard } from '../board/cards.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { priceEstimate } from '../runs/costs.ts';
import { knowledgeFrom, resolveKnowledge } from './context.ts';
import { orderSteps } from './graph.ts';

export const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const startKey = (project: string) => 'planning.start.' + project;
export const stale = () =>
  new AppError(409, 'planning.stale', 'Der Stand hat sich geändert. Lade die Vorschau erneut.');

export function withoutSecrets(ctx: AppContext, value: unknown) {
  if (JSON.stringify(value) !== JSON.stringify(ctx.redactor.redactDeep(value))) {
    throw new AppError(400, 'planning.secret', 'Entferne Zugangsdaten aus der Eingabe.');
  }
}

export function recordOperation(
  ctx: AppContext,
  project: string,
  actor: string,
  operationId: string,
  input: unknown,
  write: (repos: Repositories) => { target_id: string; version: number },
): { target_id: string; version: number; replayed: boolean } {
  const payload_digest = digest(input);
  return ctx.db.transaction(
    (tx) => {
      const repos = createRepositories(tx);
      const existing = repos.planningOperations.find(project, actor, operationId);
      if (existing) {
        if (existing.payload_digest !== payload_digest) throw stale();
        return { target_id: existing.target_id, version: existing.version, replayed: true };
      }
      const result = write(repos);
      repos.planningOperations.create({
        ...result,
        project_id: project,
        actor,
        operation_id: operationId,
        payload_digest,
      });
      return { ...result, replayed: false };
    },
    { behavior: 'immediate' },
  );
}

export function sourceCard(repos: Repositories, project: string, id: string | null) {
  if (id === null) return null;
  const card = repos.cards.get(id);
  if (!card || card.project_id !== project || card.archived) {
    throw new AppError(
      422,
      'planning.source_unavailable',
      'Die Ausgangskarte ist im Projekt nicht verfügbar.',
    );
  }
  return { id: card.id, title: card.title, body: card.body, acceptance: card.acceptance };
}

export function quote(repos: Repositories, draft: PlanDraft): PlanQuote {
  const graph = orderSteps(draft);
  // One clock sample for the entire preview, including price changes at validity boundaries.
  const now = new Date();
  const estimatePrice: typeof priceEstimate = (...args) => {
    try {
      return priceEstimate(...args);
    } catch (error) {
      if (!(error instanceof ZodError)) throw error;
      // A valid price and consumption range may exceed the ledger's safe integer precision.
      return { price_version_id: null, valid_until: null, estimate_micros: null };
    }
  };
  const lines = draft.steps.map((step) => {
    const { input_units: input, output_units: output, tool_units: tools, attempts } = step.estimate;
    const min = estimatePrice(
      repos,
      step.executor,
      step.model,
      input?.min,
      output?.min,
      tools?.min,
      now,
    );
    const max = estimatePrice(
      repos,
      step.executor,
      step.model,
      input?.max,
      output?.max,
      tools?.max,
      now,
    );
    const attempted = max.estimate_micros === null ? null : max.estimate_micros * attempts;
    const maximum = Number.isSafeInteger(attempted) ? attempted : null;
    return {
      key: step.key,
      phase: step.phase,
      price_version: max.price_version_id,
      valid_until: max.valid_until,
      min_micros: min.estimate_micros,
      max_micros: maximum,
      reason: !max.price_version_id
        ? 'missing_price'
        : max.estimate_micros === null
          ? 'missing_units'
          : maximum === null
            ? 'missing_price'
            : null,
    };
  });
  const sum = (rows: typeof lines, key: 'min_micros' | 'max_micros') => {
    if (rows.some((row) => row[key] === null)) return null;
    const total = rows.reduce((value, row) => value + row[key]!, 0);
    return Number.isSafeInteger(total) ? total : null;
  };
  return {
    lines,
    phase_costs: (['planning', 'implementation', 'testing', 'review'] as const).map((phase) => {
      const rows = lines.filter((line) => line.phase === phase);
      return { phase, min_micros: sum(rows, 'min_micros'), max_micros: sum(rows, 'max_micros') };
    }),
    price_version: [...new Set(lines.flatMap((line) => line.price_version ?? []))].sort(),
    min_micros: sum(lines, 'min_micros'),
    max_micros: sum(lines, 'max_micros'),
    critical_minutes: graph.critical,
    work_minutes: graph.total,
    parallel_lower_bound: graph.parallelLowerBound,
    order: graph.ordered.map((step) => step.key),
  };
}

export function saveRevision(
  repos: Repositories,
  plan: ProjectPlan,
  revision: number,
  draft: PlanDraft,
) {
  const { steps, edges, ...data } = draft;
  const estimate = quote(repos, draft);
  const context = resolveKnowledge(repos, plan.project_id, draft.context_refs);
  const row = repos.plans.revisions.create({
    plan_id: plan.id,
    revision,
    draft: data,
    resolved_refs: knowledgeFrom(context),
    price_version: estimate.price_version,
  });
  steps.forEach((step, position) =>
    repos.plans.steps.create({ revision_id: row.id, key: step.key, position, data: step }),
  );
  edges.forEach((edge, position) =>
    repos.plans.edges.create({ ...edge, revision_id: row.id, position }),
  );
}

export function readRevision(repos: Repositories, planId: string, version: number): PlanRevision {
  const row = repos.plans.revision(planId, version);
  if (!row) throw notFound();
  return {
    ...row,
    draft: {
      ...row.draft,
      requirements: row.draft.requirements ?? [],
      steps: repos.plans.stepsAt(row.id).map((step) => step.data),
      edges: repos.plans
        .edgesAt(row.id)
        .map(({ predecessor, successor }) => ({ predecessor, successor })),
    },
  };
}

export function preview(
  repos: Repositories,
  project: Project,
  plan: ProjectPlan,
  revision: PlanRevision,
) {
  const estimate = quote(repos, revision.draft);
  let source: ReturnType<typeof sourceCard> = null;
  try {
    source = sourceCard(repos, project.id, plan.source_card_id);
    const refs = knowledgeFrom(resolveKnowledge(repos, project.id, revision.draft.context_refs));
    const source_digest = digest(source);
    if (
      digest(refs) !== digest(revision.resolved_refs) ||
      digest(estimate.price_version) !== digest(revision.price_version)
    )
      throw stale();
    const unanswered =
      revision.draft.questions.length ||
      revision.draft.requirements.some((requirement) => requirement.question);
    if (unanswered || estimate.max_micros === null) {
      return {
        estimate,
        source,
        digest: null,
        blocked: unanswered ? 'open_questions' : 'missing_price',
      };
    }
    return {
      estimate,
      source,
      digest: digest({
        plan: plan.id,
        revision: revision.revision,
        draft: revision.draft,
        refs,
        source_digest,
        estimate,
        rules: project.rules,
        defaults: project.defaults,
        repositories: repos.projectRepos
          .listByProject(project.id)
          .sort((a, b) => a.id.localeCompare(b.id)),
      }),
      blocked: null,
    };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { estimate, source, digest: null, blocked: error.code.split('.')[1] ?? 'stale' };
  }
}

export function startCards(
  repos: Repositories,
  project: Project,
  plan: ProjectPlan,
  revision: PlanRevision,
  actor: string,
) {
  const destination = repos.columns
    .listByProject(project.id)
    .find((column) => column.role === 'backlog' && column.trigger?.on_enter !== 'start_run');
  if (!destination) {
    throw new AppError(
      422,
      'planning.no_backlog',
      'Es fehlt eine Eingangsspalte ohne automatische Starts.',
    );
  }
  const graph = orderSteps(revision.draft);
  const records = new Map(repos.plans.stepsAt(revision.id).map((record) => [record.key, record]));
  const created = new Map<string, string>();
  for (const step of graph.ordered) {
    const card = storeCard(
      repos,
      project,
      {
        column_id: destination.id,
        ...plannedCard(
          step,
          Array.from(graph.predecessors.get(step.key)!, (key) => created.get(key)!),
        ),
      },
      actor,
    );
    repos.plans.steps.update(records.get(step.key)!.id, { card_id: card.id });
    created.set(step.key, card.id);
  }
  repos.plans.update(plan.id, { state: 'started' });
}

export function plannedCard(step: PlanStep, depends_on: string[]) {
  const body = [
    step.description,
    ...(step.work_area ? ['Work area: ' + step.work_area] : []),
    ...step.paths.map((path) => '- ' + path),
  ].join('\n\n');
  const readOnly = step.role === 'planner' || step.role === 'tester' || step.role === 'reviewer';
  return {
    title: step.title,
    body,
    kind: step.role === 'planner' ? 'action' : readOnly ? 'research' : 'code',
    fields: readOnly ? { [READ_ONLY_FIELD]: true } : {},
    acceptance: [
      ...step.criteria.map((criterion) => '- [ ] ' + criterion),
      step.check_command,
    ].join('\n'),
    depends_on,
    agent_config: { executor: step.executor, model: step.model, profile: step.role },
  } satisfies Omit<CardCreate, 'column_id'>;
}
