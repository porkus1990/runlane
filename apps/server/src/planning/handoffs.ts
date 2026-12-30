import { receiptCurrent as automatedReceipt } from '../automation/plan-evidence.ts';
import { createHash } from 'node:crypto';
import type { Repositories } from '@runlane/db';
import type { PlanHandoffEvidence, PlanHandoffInput, Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { assertRunKnowledgeCurrent } from './context.ts';
import { withoutSecrets } from './service.ts';

type Step = NonNullable<ReturnType<Repositories['plans']['steps']['get']>>;
type Attempt = NonNullable<ReturnType<Repositories['plans']['attemptForRun']>>;
type Handoff = NonNullable<ReturnType<Repositories['plans']['latestHandoff']>>;

const unavailable = () =>
  new AppError(422, 'planning.handoff_required', 'Eine aktuelle, lesbare Übergabe fehlt.');
const unverified = () =>
  new AppError(
    422,
    'planning.handoff_evidence',
    'Die Übergabebelege fehlen oder stimmen nicht überein.',
  );

export function validateHandoff(
  ctx: AppContext,
  step: Step,
  run: Run,
  evidence: PlanHandoffEvidence,
) {
  withoutSecrets(ctx, evidence);
  // Inline text is transferable without granting access to external files or opening URLs.
  if (/(?:[a-z][a-z\d+.-]*:\/\/|\]\(\/|www\.)/i.test(JSON.stringify(evidence))) {
    throw new AppError(422, 'planning.handoff_link', 'Übergaben erlauben keine externen Links.');
  }
  const card = ctx.repos.cards.get(run.card_id);
  const { version, artifacts, criteria, tests } = evidence;
  if (
    !card ||
    (card.kind === 'code'
      ? version.type !== 'commit' || run.result?.revision !== version.head_sha
      : version.type !== 'source') ||
    criteria.length !== step.data.criteria.length ||
    criteria.some((item, index) => item.criterion !== step.data.criteria[index]) ||
    !tests.some((item) => item.command === step.data.check_command && item.exit_code === 0) ||
    (run.result?.tests?.command === step.data.check_command && !run.result.tests.passed) ||
    new Set(artifacts.map((artifact) => artifact.path)).size !== artifacts.length ||
    step.data.required_artifacts?.some(
      (path) => !artifacts.some((artifact) => artifact.path === path),
    ) ||
    artifacts.some(
      ({ content, sha256 }) => createHash('sha256').update(content).digest('hex') !== sha256,
    ) ||
    Buffer.byteLength(JSON.stringify(evidence)) > 16_000
  ) {
    throw unverified();
  }
}

/** Resolve upstream material within a single approved revision. The caller owns the transaction. */
export function handoffGraph(ctx: AppContext, projectId: string, revisionId: string) {
  const { repos } = ctx;
  const steps = new Map(repos.plans.stepsAt(revisionId).map((step) => [step.key, step]));
  const edges = repos.plans.edgesAt(revisionId);
  const cache = new Map<string, Handoff | undefined>();

  function predecessors(step: Step) {
    return edges
      .filter((edge) => edge.successor === step.key)
      .map((edge) => steps.get(edge.predecessor)!);
  }

  function inputs(step: Step): Handoff[] | undefined {
    const rows = predecessors(step).map(current);
    return rows.some((row) => !row) ? undefined : (rows as Handoff[]);
  }

  function receiptCurrent(step: Step, pins: PlanHandoffInput[] | null) {
    const latest = inputs(step);
    return (
      latest !== undefined &&
      latest.length === (pins?.length ?? 0) &&
      latest.every(
        (row, index) => row.id === pins?.[index]?.id && row.version === pins[index]?.version,
      )
    );
  }

  function current(step: Step): Handoff | undefined {
    if (cache.has(step.id)) return cache.get(step.id);
    // Mark before walking the graph so even corrupted cyclic data fails closed.
    cache.set(step.id, undefined);
    const handoff = repos.plans.latestHandoff(step.id);
    const attempt = handoff?.attempt_id && repos.plans.attempts.get(handoff.attempt_id);
    const run = attempt && repos.runs.get(attempt.run_id);
    const card = step.card_id && repos.cards.get(step.card_id);
    const reviewer =
      handoff?.released_by.startsWith('user:') && repos.users.get(handoff.released_by.slice(5));
    const role = reviewer && repos.access.membership(reviewer.id, projectId)?.role;
    const machine =
      handoff?.released_by === 'system' &&
      !!run &&
      !!card &&
      automatedReceipt(ctx, card, run, handoff.id, handoff.evidence);
    if (
      !handoff ||
      handoff.revoked_at ||
      (!machine &&
        (!reviewer ||
          repos.access.identity(reviewer.id)?.disabled ||
          (reviewer.role !== 'owner' && role !== 'lead' && role !== 'reviewer'))) ||
      !attempt ||
      attempt.plan_step_id !== step.id ||
      !run ||
      run.card_id !== step.card_id ||
      run.status !== 'succeeded' ||
      run.result?.completed !== true ||
      !card ||
      card.archived ||
      card.project_id !== projectId ||
      !receiptCurrent(step, attempt.handoff_inputs)
    ) {
      return undefined;
    }
    try {
      assertRunKnowledgeCurrent(ctx, run.id, card);
      validateHandoff(ctx, step, run, handoff.evidence);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return undefined;
    }
    cache.set(step.id, handoff);
    return handoff;
  }

  return { predecessors, inputs, current, receiptCurrent };
}

export function requireHandoffInputs(
  graph: ReturnType<typeof handoffGraph>,
  step: Step,
  attempt?: Attempt,
) {
  const inputs = graph.inputs(step);
  if (!inputs || (attempt && !graph.receiptCurrent(step, attempt.handoff_inputs))) {
    throw unavailable();
  }
  const bytes = inputs.reduce(
    (total, input) => total + Buffer.byteLength(JSON.stringify(input.evidence)),
    0,
  );
  if (bytes > 32_000) throw unavailable();
  return inputs;
}

export function runHandoffsCurrent(ctx: AppContext, runId: string): boolean {
  const attempt = ctx.repos.plans.attemptForRun(runId);
  if (!attempt) return true;
  const step = ctx.repos.plans.steps.get(attempt.plan_step_id);
  const revision = step && ctx.repos.plans.revisions.get(step.revision_id);
  const plan = revision && ctx.repos.plans.get(revision.plan_id);
  const project = plan && ctx.repos.projects.get(plan.project_id);
  return Boolean(
    step &&
    revision &&
    plan &&
    project &&
    !project.archived &&
    plan.current_revision === revision.revision &&
    handoffGraph(ctx, project.id, revision.id).receiptCurrent(step, attempt.handoff_inputs),
  );
}
