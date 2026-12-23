import { isDeepStrictEqual } from 'node:util';
import { READ_ONLY_CAPABILITY, STRICT_COST_FIXTURE } from '@runlane/runner-core';
import type { Repositories } from '@runlane/db';
import {
  isFinalStatus,
  RUN_STATUSES,
  USD_MICROS,
  type Card,
  type Project,
  type Runner,
} from '@runlane/shared';
import { costBalance } from '../runs/costs.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { runnerAuthorized, supportsNoShell } from '../runners/execution.ts';
import { handoffGraph, requireHandoffInputs } from './handoffs.ts';
import { plannedCard, preview, readRevision, stale, startKey } from './service.ts';

export const pauseKey = (planId: string) => 'planning.paused.' + planId;
export const planError = (reason: string, message: string) =>
  new AppError(422, 'planning.' + reason, message);
export const assignmentRequired = () =>
  planError('dispatch_pending', 'Die Planaufgabe muss zuerst koordiniert vergeben werden.');

export function stepForPlan(repos: Repositories, id: string, revision: number, key: string) {
  const plan = repos.plans.get(id);
  if (!plan) throw notFound();
  if (plan.state !== 'started' || plan.current_revision !== revision) throw stale();
  const data = readRevision(repos, id, revision);
  const step = repos.plans.stepsAt(data.id).find((row) => row.key === key);
  if (!step?.card_id) throw notFound();
  return { plan, revision: data, step, cardId: step.card_id };
}

const openStatuses = RUN_STATUSES.filter((status) => !isFinalStatus(status));
const pathsOverlap = (a: string[], b: string[]) =>
  !a.length ||
  !b.length ||
  a.some((left) =>
    b.some(
      (right) => left === right || left.startsWith(right + '/') || right.startsWith(left + '/'),
    ),
  );
const pathIsBounded = (path: string) =>
  path.split('/').every((part) => part !== '.' && part !== '..' && /^[\w .-]+$/.test(part));

/** Derive all execution policy from the approved revision. The caller must hold a write transaction. */
export function dispatchPlan(
  ctx: AppContext,
  card: Card,
  project: Project,
  runner: Runner,
  revisionNumber?: number,
  runId?: string,
) {
  const { repos } = ctx;
  const step = repos.plans.stepForCard(card.id);
  if (!step) throw notFound();
  const storedRevision = repos.plans.revisions.get(step.revision_id);
  const plan = storedRevision && repos.plans.get(storedRevision.plan_id);
  if (!storedRevision || !plan || plan.project_id !== project.id || card.project_id !== project.id)
    throw notFound();
  if (
    plan.state !== 'started' ||
    storedRevision.revision !== plan.current_revision ||
    (revisionNumber !== undefined && revisionNumber !== plan.current_revision)
  )
    throw stale();
  if (
    repos.settings.findByKey(startKey(project.id))?.value !== true ||
    repos.settings.findByKey(pauseKey(plan.id))?.value === true ||
    repos.settings.getValue('automation_paused')
  ) {
    throw planError('paused', 'Die Vergabe von Planaufgaben ist pausiert.');
  }
  const revision = readRevision(repos, plan.id, plan.current_revision);
  const snapshot = preview(repos, project, plan, revision);
  if (!snapshot.digest || snapshot.digest !== revision.approval_digest) throw stale();
  const attempts = repos.plans.attemptsOf(step.id);
  const own = runId && repos.plans.attemptForRun(runId);
  if (runId && (!own || own.plan_step_id !== step.id || own.runner_id !== runner.id))
    throw assignmentRequired();
  if (own) {
    const user = own.requested_by.startsWith('user:') && repos.users.get(own.requested_by.slice(5));
    if (
      !user ||
      repos.access.identity(user.id)?.disabled ||
      (user.role !== 'owner' && repos.access.membership(user.id, project.id)?.role !== 'lead')
    ) {
      throw planError('assignment_revoked', 'Die Berechtigung für diese Vergabe wurde entzogen.');
    }
  }
  const { data } = step;
  const graph = handoffGraph(ctx, project.id, revision.id);
  if (graph.current(step))
    throw planError('already_accepted', 'Die Planaufgabe wurde bereits abgenommen.');
  const latest = attempts.at(-1);
  if (
    !own &&
    latest &&
    repos.runs.get(latest.run_id)?.status === 'succeeded' &&
    graph.receiptCurrent(step, latest.handoff_inputs)
  )
    throw planError('review_pending', 'Das vorhandene Ergebnis wartet auf Abnahme.');
  if (!own && attempts.length >= data.estimate.attempts)
    throw planError('attempt_limit', 'Die freigegebene Anzahl der Versuche ist erreicht.');
  const peers = repos.plans.stepsAt(revision.id);
  const predecessors = graph.predecessors(step);
  for (const predecessor of predecessors) {
    if (!repos.plans.attemptsOf(predecessor.id).some((attempt) => attempt.accepted_by)) {
      throw planError('dependencies', 'Mindestens eine Vorgängeraufgabe wartet auf Abnahme.');
    }
    const released = graph.current(predecessor);
    const accepted = released?.attempt_id && repos.plans.attempts.get(released.attempt_id);
    if (data.role === 'reviewer' && accepted && accepted.runner_id === runner.id)
      throw planError('independent_review', 'Die Prüfung benötigt einen anderen Runner.');
  }
  const inputs = requireHandoffInputs(graph, step, own || undefined);
  const expected = plannedCard(
    data,
    predecessors.map((item) => item.card_id!),
  );
  // Card order is cosmetic. Every execution input comes from the approved revision.
  const actual = { ...card, depends_on: [...card.depends_on].sort() };
  const planCard = { ...expected, depends_on: [...expected.depends_on].sort() };
  if (
    Object.entries(planCard).some(
      ([field, value]) => !isDeepStrictEqual(value, actual[field as keyof Card]),
    ) ||
    card.custom_kind ||
    card.external_ref ||
    card.schedule ||
    card.archived ||
    project.archived
  )
    throw stale();
  if (!data.paths.every(pathIsBounded))
    throw planError('paths', 'Ein freigegebener Schreibpfad ist ungültig.');
  if (data.phase === 'planning' && data.role !== 'planner')
    throw planError('role', 'Eine reine Planungsaufgabe benötigt die Planungsrolle.');
  const restricted = card.kind === 'research' || card.kind === 'action';
  if (
    runner.status === 'offline' ||
    !runnerAuthorized(ctx, runner, project, restricted) ||
    !runner.capabilities.executors.includes(data.executor) ||
    data.required_tools?.some((tool) => !runner.capabilities.tools.includes(tool)) ||
    (restricted &&
      (!supportsNoShell(runner, data.executor) ||
        !runner.capabilities.tools.includes(READ_ONLY_CAPABILITY)))
  ) {
    throw planError('runner_unavailable', 'Der Runner ist für diese Planaufgabe nicht verfügbar.');
  }
  // Strict cost accounting currently has an enforceable ceiling only on the local fixture.
  // Without the strict profile the estimate is a soft limit: the run stops when the reported cost
  // passes it, which a provider does not guarantee.
  const strict = project.defaults.strict_budget === true;
  if (
    strict &&
    (process.env.NODE_ENV !== 'test' ||
      data.executor !== 'fake' ||
      runner.kind !== 'embedded' ||
      !runner.capabilities.tools.includes(STRICT_COST_FIXTURE))
  ) {
    throw planError('unbounded', 'Für die Planaufgabe fehlt eine verbindliche Kostenobergrenze.');
  }
  const max = snapshot.estimate.lines.find((line) => line.key === step.key)?.max_micros;
  if (max == null) throw stale();
  const available = strict ? null : costBalance(repos, new Date(), project).available_micros;
  if (!own && available !== null && available < max / data.estimate.attempts) {
    throw planError('budget', 'Das Projektbudget reicht für die geschätzten Kosten nicht aus.');
  }
  const open = repos.runs.listByStatus(openStatuses).filter((run) => run.id !== runId);
  const projectCards = new Set(repos.cards.listByProject(project.id).map((card) => card.id));
  const projectOpen = open.filter((run) => projectCards.has(run.card_id));
  const openCards = new Set(projectOpen.map((run) => run.card_id));
  const peerOpen = peers.filter((peer) => peer.card_id && openCards.has(peer.card_id));
  const runnerOpen = open.filter(
    (run) => (repos.plans.attemptForRun(run.id)?.runner_id ?? run.runner_id) === runner.id,
  );
  if (
    (!own &&
      (open.length >= repos.settings.getValue('max_parallel') ||
        projectOpen.length >= (project.defaults.max_parallel_runs ?? 1) ||
        peerOpen.length >= (revision.draft.parallelism ?? 1) ||
        runnerOpen.length >= runner.limits.max_parallel)) ||
    peerOpen.some((peer) => pathsOverlap(data.paths, peer.data.paths))
  ) {
    throw planError(
      'capacity',
      'Ein freier oder konfliktfreier Platz für diese Planaufgabe fehlt.',
    );
  }
  if (openCards.has(card.id)) throw assignmentRequired();
  return {
    step,
    attempt: attempts.length + 1,
    inputs: inputs.map(({ id, version }) => ({ id, version })),
    handoffs: inputs.map((input, index) => ({
      project_id: project.id,
      plan_id: plan.id,
      revision: revision.revision,
      step_key: predecessors[index]!.key,
      attempt_id: input.attempt_id,
      handoff_version: input.version,
      next_role: step.data.role,
      ...input.evidence,
    })),
    costCard: {
      ...card,
      agent_config: {
        ...card.agent_config,
        max_cost_usd: max / data.estimate.attempts / USD_MICROS,
      },
    },
  };
}
