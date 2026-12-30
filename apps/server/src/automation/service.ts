import { classifyOrder, classificationReason } from './classification.ts';
import { scheduleFeedback } from './feedback.ts';
import { unattended } from './metrics.ts';
import { evidenceFor } from './quality-evidence.ts';
import { canIntegratePlan, pinnedHandoff, publishHandoff } from './plan-evidence.ts';
import { catchUp, LATE_MS } from '../schedule/scheduler.ts';
import { updateCard } from '../board/cards.ts';
import { answerConvention, letAgentDecide } from './conventions.ts';
import type { WorkReason } from '@runlane/shared/work-state';
import {
  cancelRuns,
  completeOrder,
  continueOrder,
  EDITED,
  letDecide,
  switchOff,
  switchOn,
} from './handling.ts';
import { OWNER_ACTED, owned, runsUsedUp } from './owner.ts';
import { placeCard } from './place.ts';
import { linkPull, namedPull } from './pull-link.ts';
import { limitLock } from '../runs/limit-lock.ts';
import { isParked } from '../runs/state.ts';
import { readRevision } from '../planning/service.ts';
import { newId } from '@runlane/db';
import type { Card, Actor, Project, Run } from '@runlane/shared';
import { isFinalStatus } from '@runlane/shared';
import type {
  AutomationPolicy,
  AutomationIntent,
  AutomationCommand,
} from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { runRepo } from '../new-project/state.ts';
import { runService } from '../runs/service.ts';
import { runnerMatches } from '../runs/capacity.ts';
import { automationState } from '../runs/settings.ts';
import { projectBudgetSpent } from '../runs/limits.ts';
import { followUps } from '../runs/follow-ups.ts';
import { followRun } from '../runs/movement.ts';
import { NOT_COMPLETED } from '../runs/common.ts';
import { atomically } from '../runs/transitions.ts';
import { confirmByStart, SHELL_TOOL, unresolved } from '../runs/external.ts';
import {
  dependencies,
  getPolicy,
  guard,
  hash,
  active,
  authority,
  isOwner,
  policyHash,
  scopeHash,
  stale,
  scopeError,
  setAside,
  type Mandate,
  standing,
} from './store.ts';
import { sourceGuard, isSourceMandateCurrent } from './sources.ts';
import { nextPickup, returnToReady } from './pickup.ts';
import { resume } from './resume.ts';
import { reworkOpenFindings } from '../runs/review.ts';
import { decide, type Step } from './decision.ts';
import { gitService } from '../git/service.ts';
import { handsFree, pullStepsDecision, REVIEW_UNAVAILABLE, reviewOf } from './hands-free.ts';
import { evaluateQuality, mergeApproved } from './quality.ts';
import { stepAccepted, dispatchStep, stepReady } from './steps.ts';

const now = () => new Date().toISOString();
const conflict = () =>
  new AppError(409, 'automation.active', 'Für diese Karte besteht schon ein Auftrag oder Lauf.');
const eligibleKind = (c: Card) => ['action', 'research', 'code'].includes(c.kind);
function trace(ctx: AppContext, intent: AutomationIntent, actor: Actor, action: string) {
  const { version, state, reason, run_id } = intent;
  const payload = {
    version,
    state,
    reason,
    run_id,
    ...(state === 'done' && run_id ? { unattended: unattended(ctx, run_id) } : {}),
  };
  const project_id = ctx.repos.cards.get(intent.card_id)?.project_id;
  if (project_id)
    ctx.events.publish({
      type: 'automation.updated',
      project_id,
      data: { card_id: intent.card_id },
    });
  ctx.repos.cardEvents.create({
    card_id: intent.card_id,
    actor,
    type: 'automation.' + action,
    payload,
  });
  ctx.repos.auditLog.create({
    action: 'automation.' + action,
    actor,
    target: intent.card_id,
    details: payload,
  });
}
export function savePolicy(
  ctx: AppContext,
  project: Project,
  actor: Actor,
  input: AutomationPolicy,
) {
  return atomically(ctx, () => {
    const repo = ctx.repos.automation.policies;
    const prior = repo.get(project.id);
    const old = getPolicy(ctx, project.id);
    if (!isOwner(ctx, actor) || project.archived) throw scopeError();
    if (old.version !== input.version) throw stale();
    if (input.repo_id && ctx.repos.projectRepos.get(input.repo_id)?.project_id !== project.id)
      throw scopeError();
    if (input.mode === 'pr' && input.goal !== 'pr') throw scopeError();
    const policy = { ...input, version: old.version + 1 };
    const changed = policyHash(old) !== policyHash(input);
    const before = authority(ctx, project.id);
    const rec = {
      project_id: project.id,
      policy,
      activated_by: changed || !prior ? actor : prior.activated_by,
      activated_at:
        changed || !prior
          ? new Date(
              Math.max(Date.now(), Date.parse(prior?.activated_at ?? '1970') + 1),
            ).toISOString()
          : prior.activated_at,
    };
    if (prior) repo.update(project.id, rec);
    else repo.create({ id: project.id, ...rec });
    ctx.repos.auditLog.create({
      actor,
      action: 'automation.policy',
      target: project.id,
      details: {
        version: policy.version,
        mode: policy.mode,
        paused: policy.paused,
        hash: policyHash(policy),
      },
    });
    for (const row of ctx.repos.automation.inProject(project.id)) {
      if (!active(row.intent)) continue;
      // The standing order covers the whole project: the owner's new rules apply to its cards too.
      const keeps =
        standing(input) &&
        row.origin === 'user' &&
        row.policy_hash === before &&
        isOwner(ctx, actor);
      ctx.repos.automation.update(row.id, {
        due: now(),
        ...(keeps ? { policy_hash: authority(ctx, project.id) } : {}),
      });
    }
    if (policy.mode === 'off' || policy.mode === 'observe') switchOff(ctx, project.id, old);
    else switchOn(ctx, project.id, policy);
    ctx.events.publish({ type: 'automation.updated', project_id: project.id, data: {} });
    return policy;
  });
}
function scopedRepo(ctx: AppContext, c: Card, p: AutomationPolicy): WorkReason | null {
  if (c.kind === 'action') return null;
  const repos = ctx.repos.projectRepos.listByProject(c.project_id);
  const repo = runRepo(ctx, c);
  if (c.kind === 'code' && (!repo || (!c.agent_config.repo_id && repos.length > 1)))
    return 'repository';
  if (repo && ((p.repo_id && repo.id !== p.repo_id) || repo.default_branch !== p.branch))
    return 'scope';
  return null;
}
function create(
  ctx: AppContext,
  card: Card,
  owner: Actor,
  p: AutomationPolicy,
  origin: Mandate['origin'],
  parent?: Mandate,
  rootId?: string,
  series = false,
) {
  const a = ctx.repos.automation;
  const project = ctx.repos.projects.get(card.project_id);
  if (card.agent_config.profile === 'reviewer' && origin !== 'plan') throw scopeError();
  if (
    !project ||
    project.archived ||
    card.archived ||
    !isOwner(ctx, owner) ||
    !eligibleKind(card) ||
    (card.schedule && ('at' in card.schedule === series || origin !== 'user')) ||
    (series && (!card.schedule || !!card.external_ref)) ||
    !sourceGuard(ctx, card)
  )
    throw scopeError();
  if (p.mode === 'off' || p.paused || (p.valid_until && Date.parse(p.valid_until) <= Date.now()))
    throw new AppError(409, 'automation.off', 'Automatik ist nicht aktiv.');
  if (runService(ctx).openRun(card.id)) throw conflict();
  if (!!ctx.repos.plans.stepForCard(card.id) !== (origin === 'plan')) throw scopeError();
  const prev = a.byCard(card.id);
  const root_id = parent?.root_id ?? rootId ?? newId();
  const observing = p.mode === 'observe';
  const at = card.schedule && 'at' in card.schedule ? card.schedule.at : null;
  if (at && !observing) {
    updateCard(ctx, card.id, { schedule: null }, owner);
    card = ctx.repos.cards.get(card.id)!;
  }
  const intent: AutomationIntent = {
    ...(series ? { series: true } : {}),
    ...(at ? { not_before: at } : {}),
    since: now(),
    card_id: card.id,
    state: observing ? 'observed' : 'waiting',
    reason: observing ? 'observing' : 'queued',
    goal: p.goal,
    run_id: null,
    parent_id: parent?.card_id ?? null,
    version: (prev?.intent.version ?? 0) + 1,
    next_at: null,
  };
  const fields = {
    project_id: project.id,
    card_id: card.id,
    root_id,
    owner,
    origin,
    policy_hash: authority(ctx, project.id),
    scope_hash: scopeHash(ctx, card, project),
    intent,
    due: observing ? null : now(),
  };
  let record = prev ? a.update(prev.id, fields)! : a.create(fields);
  if (observing) {
    const preview = next(ctx, record, card, p, true);
    record = a.update(record.id, { intent: { ...intent, reason: preview.reason } })!;
  }
  trace(ctx, record.intent, owner, 'commissioned');
  return record;
}
// The scheduler calls this in the transaction that advances the job and stores
// its child. A child has its own cost envelope and never inherits a column grant.
export function commissionOccurrence(
  ctx: AppContext,
  template: Card,
  child: Card,
  occurred: string,
) {
  const a = ctx.repos.automation;
  const series = a.byCard(template.id);
  const p = getPolicy(ctx, template.project_id);
  if (
    !series?.intent.series ||
    !active(series.intent) ||
    guard(ctx, series, template, p) ||
    child.project_id !== template.project_id
  )
    throw scopeError();
  const operation = 'occurrence:' + hash([template.id, occurred]);
  if (a.operation(operation)) throw conflict();
  const m = create(ctx, child, series.owner, p, 'user');
  a.operations.create({
    operation,
    card_id: template.id,
    root_id: m.root_id,
    fingerprint: hash([series.id, series.intent.version, child.id]),
    state: 'applied',
  });
}

// Legacy callers may wake an existing mandate. They cannot supply a new
// executor, bypass a future appointment or grant another attempt.
export function startManaged(ctx: AppContext, card: Card, actor: Actor) {
  const m = ctx.repos.automation.byCard(card.id);
  if (!m || !active(m.intent)) return;
  if (
    !isOwner(ctx, actor) ||
    m.intent.series ||
    m.origin === 'plan' ||
    m.intent.run_id ||
    m.intent.state === 'paused'
  )
    throw conflict();
  const run = atomically(ctx, () => {
    advance(ctx, m.id);
    const id = ctx.repos.automation.get(m.id)?.intent.run_id;
    return id ? ctx.repos.runs.get(id) : undefined;
  });
  if (!run) throw scopeError();
  return run;
}

export function commissionSource(
  ctx: AppContext,
  cardId: string,
  approvedBy: Actor,
  policyVersion: number,
) {
  const c = ctx.repos.cards.get(cardId);
  if (!c || !isSourceMandateCurrent(ctx, c) || ctx.repos.automation.byCard(cardId)) return false;
  const p = getPolicy(ctx, c.project_id);
  if (
    !p.allow_sources ||
    p.version !== policyVersion ||
    p.paused ||
    p.mode === 'off' ||
    !p.repo_id ||
    scopedRepo(ctx, c, p) ||
    !isOwner(ctx, approvedBy)
  )
    return false;
  create(ctx, c, approvedBy, p, 'source');
  return true;
}
export function command(ctx: AppContext, cardId: string, actor: Actor, input: AutomationCommand) {
  return atomically(ctx, () => {
    const card = ctx.repos.cards.get(cardId);
    if (!card) throw notFound();
    if (!isOwner(ctx, actor)) throw scopeError();
    const a = ctx.repos.automation;
    const p = getPolicy(ctx, card.project_id);
    const operation = 'command:' + hash([actor, input.operation_id]);
    const fingerprint = hash([cardId, input]);
    const prior = a.operation(operation);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw stale();
      return;
    }
    const current = a.byCard(cardId);
    if (input.policy_version !== p.version || input.version !== (current?.intent.version ?? 0))
      throw stale();
    const { action } = input;
    let rec: Mandate;
    if (action === 'start' || action === 'start_series' || action === 'retry') {
      if (input.updated_at !== card.updated_at) throw stale();
      if (action !== 'retry' && current && active(current.intent)) throw conflict();
      if (action === 'retry' && (!current || current.intent.state !== 'decision')) throw stale();
      if (action === 'retry' && current) {
        if (current.intent.series) throw scopeError();
        if (
          current.intent.parent_id ||
          current.origin === 'plan' ||
          unresolved(ctx.repos.cardEvents.listByCard(card.id)).length ||
          a
            .family(current.root_id)
            .some((child) => child.id !== current.id && active(child.intent)) ||
          a
            .spending(current.root_id)
            .some(
              (op) =>
                ['pending', 'reconcile'].includes(op.state) ||
                (p.budget_usd !== null &&
                  !!op.run_id &&
                  ctx.repos.costs.hold(op.run_id)?.state === 'uncertain'),
            )
        )
          throw scopeError();
        const run = current.intent.run_id && ctx.repos.runs.get(current.intent.run_id);
        if (run && run.status === 'succeeded') throw scopeError();
      }
      rec = create(
        ctx,
        card,
        actor,
        p,
        'user',
        undefined,
        action === 'retry' ? current?.root_id : undefined,
        action === 'start_series',
      );
    } else if (action === 'continue' || action === 'complete') {
      if (!current) throw stale();
      rec =
        action === 'continue'
          ? continueOrder(ctx, card, actor, input.text)
          : completeOrder(ctx, card, actor, !!input.confirm);
    } else if (action === 'let_decide') {
      if (!current || !active(current.intent)) throw stale();
      letDecide(ctx, card, actor);
      rec = a.byCard(cardId)!;
    } else {
      if (!current || !active(current.intent)) throw stale();
      const halt = action === 'cancel' || action === 'revoke';
      if (!halt && (action === 'resume') !== (current.intent.state === 'paused')) throw stale();
      const intent: AutomationIntent = {
        ...current.intent,
        since: now(),
        version: current.intent.version + 1,
        state: halt ? 'revoked' : action === 'pause' ? 'paused' : 'waiting',
        reason: halt ? 'revoked' : action === 'pause' ? 'paused' : 'queued',
        next_at: null,
      };
      rec = a.update(current.id, { intent, due: halt || action === 'pause' ? null : now() })!;
      trace(ctx, intent, actor, action);
      if (halt) {
        if (current.intent.series && card.schedule)
          updateCard(ctx, card.id, { schedule: null }, actor);
        const single = current.intent.parent_id !== null || current.origin === 'plan';
        const family = single ? [current] : a.family(current.root_id);
        for (const child of family) {
          if (child.id !== current.id && active(child.intent)) {
            const closed: AutomationIntent = {
              ...child.intent,
              state: 'revoked',
              reason: 'revoked',
              next_at: null,
              version: child.intent.version + 1,
            };
            a.update(child.id, { intent: closed, due: null });
            trace(ctx, closed, actor, action);
          }
        }
        for (const op of a.spending(current.root_id)) {
          if (!op.run_id) continue;
          const r = ctx.repos.runs.get(op.run_id);
          if (!r || isFinalStatus(r.status) || (single && r.card_id !== card.id)) continue;
          if (action === 'cancel' || r.status === 'queued') runService(ctx).cancel(r.id, actor);
        }
        placeCard(ctx, rec.id);
      } else placeCard(ctx, rec.id);
    }
    a.operations.create({
      card_id: cardId,
      root_id: rec.root_id,
      operation,
      fingerprint,
      state: 'applied',
    });
  });
}

function parts(
  ctx: AppContext,
  m: Mandate,
  card: Card,
  p: AutomationPolicy,
  preview: boolean,
): WorkReason | null {
  const linked = followUps(ctx, card.id);
  if (!linked.length) return null;
  // Under the standing order parts are cards like all others; the task only waits for them.
  if (owned(m, p)) {
    const open = linked.some(
      (item) =>
        !item.archived &&
        item.role !== 'done' &&
        ctx.repos.automation.byCard(item.id)?.intent.state !== 'done',
    );
    return open && (card.kind !== 'code' || !card.pr) ? 'children' : null;
  }
  // A column is cosmetic. Only a verified child in this family can discharge a part.
  const pending = linked.filter((item) => {
    const part = ctx.repos.automation.byCard(item.id);
    return item.archived || part?.root_id !== m.root_id || part.intent.state !== 'done';
  });
  if (!pending.length) return null;
  if (
    m.origin === 'source' ||
    m.origin === 'plan' ||
    m.intent.parent_id ||
    linked.length > p.max_children
  )
    return 'child_limit';
  const approved: Card[] = [];
  for (const item of pending) {
    if (item.archived) return 'scope';
    const existing = ctx.repos.automation.byCard(item.id);
    if (existing) {
      if (existing.root_id !== m.root_id || !active(existing.intent)) return 'scope';
      continue;
    }
    const c = ctx.repos.cards.get(item.id);
    const event = ctx.repos.cardEvents
      .listByCard(card.id)
      .find((e) => e.type === 'follow_up_created' && e.payload.card_id === item.id);
    const author = event?.actor;
    if (
      !c ||
      c.archived ||
      c.schedule ||
      c.external_ref ||
      c.project_id !== card.project_id ||
      !author?.startsWith('agent:') ||
      ctx.repos.automation.operation('run:' + author.slice(6))?.root_id !== m.root_id ||
      event?.payload.part_of_task !== true ||
      ctx.repos.cardEvents
        .listByCard(c.id)
        .some((e) => e.type === 'updated' || e.type === 'archived') ||
      !eligibleKind(c) ||
      c.kind === 'action' ||
      (c.kind === 'code' &&
        (card.kind !== 'code' || runRepo(ctx, card)?.id !== runRepo(ctx, c)?.id)) ||
      Object.keys(c.agent_config).length ||
      scopedRepo(ctx, c, p) ||
      ctx.repos.runs.listByCard(c.id).length
    )
      return 'scope';
    approved.push(c);
  }
  if (!preview) for (const child of approved) create(ctx, child, m.owner, p, 'part', m);
  return 'children';
}

/**
 * The merge is the owner's word that the work is accepted, whatever the last run left open. Up to
 * the pull request nobody else merges; beyond it only the merge button of the owner counts.
 */
function mergedByPerson(ctx: AppContext, m: Mandate, c: Card, p: AutomationPolicy): boolean {
  if (c.pr?.state !== 'merged' || p.goal === 'release') return false;
  return (
    owned(m, p) ||
    p.goal === 'pr' ||
    handsFree(p) ||
    ctx.repos.cardEvents
      .listByCard(c.id)
      .some(
        (e) =>
          e.type === 'accepted' &&
          e.payload.merged === true &&
          e.payload.number === c.pr?.number &&
          e.actor.startsWith('user:'),
      )
  );
}

/**
 * Why no connected runner takes a queued run. Only without any runner it is just a matter of
 * waiting; otherwise the owner has to do something.
 */
function noRunner(
  ctx: AppContext,
  run: { executor: Run['executor'] | null },
  card: Card,
): WorkReason {
  const connected = ctx.repos.runners.list().filter((h) => h.status !== 'offline');
  if (!connected.length) return 'offline';
  const able = connected.filter(
    (h) => !run.executor || h.capabilities.executors.includes(run.executor),
  );
  const cli = run.executor === 'claude-code' || run.executor === 'codex-cli';
  const lack = (h: (typeof able)[number]): WorkReason | null => {
    const info = h.capabilities;
    if (cli && info.agent_auth?.[run.executor as 'claude-code'] !== 'ready') return 'agent_login';
    const storage = info.storage;
    if (cli && storage && storage.free_bytes !== null && storage.free_bytes < storage.min_bytes)
      return 'disk_full';
    if (card.kind === 'code' && !info.tools.includes('git')) return 'tools_missing';
    return null;
  };
  const reasons = able.map(lack);
  return (reasons.length && reasons.every(Boolean) && reasons[0]) || 'access_missing';
}

export function next(
  ctx: AppContext,
  m: Mandate,
  c: Card,
  p: AutomationPolicy,
  preview = false,
): Step {
  const project = ctx.repos.projects.get(c.project_id)!;
  const stop = preview ? null : guard(ctx, m, c, p);
  const standingOrder = owned(m, p);
  const hold: WorkReason | null =
    stop === 'paused' || p.paused ? 'paused' : m.intent.held ? 'held' : null;
  const unstopped = !stop || stop === 'paused';
  const r = m.intent.run_id ? ctx.repos.runs.get(m.intent.run_id) : undefined;
  if (m.intent.run_id && !r) return { state: 'decision', reason: 'result_missing' };
  if (!stop && m.intent.not_before && !r) {
    const delta = Date.now() - Date.parse(m.intent.not_before);
    if (delta < 0) return { state: 'waiting', reason: 'scheduled' };
    if (delta > LATE_MS && !catchUp(ctx)) return { state: 'decision', reason: 'missed' };
  }
  if (m.intent.series && !stop) return { state: 'waiting', reason: 'scheduled' };
  if (r && isFinalStatus(r.status) && m.origin !== 'plan' && mergedByPerson(ctx, m, c, p))
    return { state: 'done', reason: 'merged', effect: 'close' };
  // One more run was asked for.
  if (m.intent.resume && unstopped && (!r || isFinalStatus(r.status)))
    return hold
      ? { state: 'waiting', reason: hold }
      : { state: 'waiting', reason: 'queued', effect: 'enqueue' };
  if (standingOrder && unstopped && r && isFinalStatus(r.status)) {
    if (c.pr?.state === 'closed') return { state: 'decision', reason: 'pr_closed' };
    if (namedPull(ctx, c, r))
      return hold
        ? { state: 'waiting', reason: hold }
        : { state: 'review', reason: 'checks_pending', effect: 'link' };
  }
  if (unstopped && r && handsFree(p) && m.origin !== 'plan') {
    const step = pullStepsDecision(ctx, c, r);
    if (step && step.action !== 'decision' && hold) return { state: 'waiting', reason: hold };
    if (step?.action === 'merge') return { state: 'review', reason: step.reason, effect: 'merge' };
    if (step) return { state: step.action === 'wait' ? 'review' : 'decision', reason: step.reason };
  }
  const missing: WorkReason | null =
    !c.title.trim() || !c.body.trim() ? 'missing_fields' : scopedRepo(ctx, c, p);
  const pending = unresolved(ctx.repos.cardEvents.listByCard(c.id));
  // What the shell of a run did is part of its failure; only a plugin call needs its own answer.
  const external = standingOrder
    ? pending.some((e) => e.payload.tool !== SHELL_TOOL)
    : pending.length > 0;
  const unfinished =
    r?.exit_reason === NOT_COMPLETED && pending.every((e) => e.payload.tool === SHELL_TOOL);
  const plan = m.origin === 'plan';
  const deps = plan ? (stepReady(ctx, c) as WorkReason | null) : dependencies(ctx, c);
  if (!stop && deps && r && r.status !== 'cancelled' && r.status !== 'failed')
    return {
      state: deps === 'dependency' || deps === 'paused' ? 'waiting' : 'decision',
      reason: deps,
    };
  const capacity: WorkReason | null =
    automationState(ctx).budget_exhausted || projectBudgetSpent(ctx, project) ? 'budget' : null;
  const children =
    !stop &&
    !external &&
    r?.status === 'succeeded' &&
    !(standingOrder ? c.kind === 'code' : handsFree(p) && !plan)
      ? parts(ctx, m, c, p, preview)
      : null;
  const inputs = {
    policy: p,
    stop: stop ?? (plan && deps === 'paused' ? ('paused' as const) : null),
    held: !!m.intent.held,
    status: r?.status ?? null,
    missing,
    unresolved: external,
    unfinished,
    dependencies: deps,
    capacity,
    children,
  };
  if (preview && !missing && !deps && !external && !stop && !r) {
    const reason = classificationReason(ctx, c, p) as WorkReason | null;
    if (reason) return { state: p.mode === 'observe' ? 'observed' : 'decision', reason };
  }
  const result = decide(inputs);
  if (result.effect === 'verify' && r) {
    const accepted = plan && stepAccepted(ctx, c, r.id);
    const pinned = plan && !accepted && pinnedHandoff(ctx, c, r, p);
    const quality =
      (accepted || pinned) && c.kind !== 'code'
        ? { action: 'done' as const, reason: 'result_confirmed' as const }
        : evaluateQuality(ctx, c, r, p);
    if (
      plan &&
      !accepted &&
      (quality.action === 'done' || quality.action === 'merge') &&
      (quality.action === 'merge'
        ? !canIntegratePlan(ctx, c, r, p)
        : preview || !publishHandoff(ctx, m, c, r, p))
    )
      return { state: 'decision', reason: 'review_required' };
    return decide({ ...inputs, quality });
  }
  if (r?.status === 'queued' && !stop && !hold && !capacity) {
    const parent = r.parent_run_id ? ctx.repos.runs.get(r.parent_run_id) : undefined;
    if (
      r.not_before &&
      Date.parse(r.not_before) > Date.now() &&
      parent?.exit_reason === 'usage_limit'
    )
      return { state: 'queued', reason: 'usage_limit' };
    if (standingOrder && limitLock(ctx, r)) return { state: 'queued', reason: 'usage_limit' };
    const hosts = ctx.repos.runners
      .list()
      .filter((h) => h.status !== 'offline' && runnerMatches(ctx, h, r, c, project));
    if (!hosts.length)
      return standingOrder
        ? { state: 'queued', reason: noRunner(ctx, r, c) }
        : { state: 'queued', reason: 'offline' };
    if (!hosts.some((h) => h.status === 'online')) return { state: 'queued', reason: 'busy' };
  }
  return result;
}
function record(ctx: AppContext, m: Mandate, s: Step) {
  const a = ctx.repos.automation;
  const latest = a.get(m.id)!;
  const differs = latest.intent.state !== s.state || latest.intent.reason !== s.reason;
  const traced = ctx.repos.cardEvents
    .listByCard(latest.card_id)
    .findLast((e) => e.type === 'automation.status' || e.type === 'automation.commissioned');
  // A pause and back is no step of the task: no history, no second notice.
  const changed =
    differs &&
    s.reason !== 'paused' &&
    !(
      latest.intent.reason === 'paused' &&
      traced?.payload.state === s.state &&
      traced.payload.reason === s.reason
    );
  const due =
    s.reason === 'scheduled' && m.intent.not_before
      ? new Date(m.intent.not_before).toISOString()
      : ['done', 'revoked', 'observed', 'paused'].includes(s.state)
        ? null
        : new Date(Date.now() + (s.state === 'decision' ? 10000 : 3000)).toISOString();
  const intent = {
    ...latest.intent,
    since: changed ? now() : (latest.intent.since ?? latest.created_at),
    state: s.state,
    reason: s.reason,
    next_at: due,
  };
  a.update(m.id, { intent, due });
  if (changed) trace(ctx, intent, 'system', 'status');
  else if (differs)
    ctx.events.publish({
      type: 'automation.updated',
      project_id: latest.project_id,
      data: { card_id: latest.card_id },
    });
  placeCard(ctx, m.id);
  return intent;
}

/**
 * The owner changed the settings of the project, not the task: a standing order goes on under the
 * new settings. Any edit of the card itself still stops its order.
 */
function followSettings(ctx: AppContext, m: Mandate, c: Card, p: AutomationPolicy): Mandate {
  if (!owned(m, p) || guard(ctx, m, c, p) !== 'changed') return m;
  const events = ctx.repos.cardEvents.listByCard(c.id);
  // What the owner accepted before is settled.
  const start = events.findLastIndex(
    (e) =>
      e.type === 'automation.commissioned' ||
      (e.type === OWNER_ACTED && ['continue', 'accept'].includes(String(e.payload.action))),
  );
  // The system only adds the criteria the task already names (`classification.ts`).
  const task = (e: (typeof events)[number]) =>
    e.type === 'updated' &&
    e.actor !== 'system' &&
    !isOwner(ctx, e.actor) &&
    (e.payload.fields as string[] | undefined)?.some(
      (f) => !['labels', 'priority', 'due_at', 'assignee'].includes(f),
    );
  if (start < 0 || events.slice(start).some(task)) return m;
  const scope_hash = scopeHash(ctx, c, ctx.repos.projects.get(c.project_id)!);
  const a = ctx.repos.automation;
  const op = m.intent.run_id && a.operation('run:' + m.intent.run_id);
  if (op) a.operations.update(op.id, { fingerprint: scope_hash });
  return a.update(m.id, { scope_hash })!;
}

function advance(ctx: AppContext, id: string) {
  const a = ctx.repos.automation;
  let m = a.get(id);
  if (!m || !active(m.intent) || m.intent.state === 'paused') return;
  const c = ctx.repos.cards.get(m.card_id);
  if (!c) return;
  const p = getPolicy(ctx, c.project_id);
  m = followSettings(ctx, m, c, p);
  // The merge accepts the work: rework and review that still wait or run are obsolete.
  if (c.pr?.state === 'merged' && m.intent.run_id && m.origin !== 'plan' && owned(m, p)) {
    cancelRuns(ctx, c.id, 'system');
    m = a.get(id)!;
  }
  const last = m.intent.run_id ? ctx.repos.runs.get(m.intent.run_id) : undefined;
  if (m.intent.edited && last && isFinalStatus(last.status)) {
    const { edited: _, ...intent } = m.intent;
    const worked = last.status === 'succeeded' || last.exit_reason === NOT_COMPLETED;
    m = a.update(id, {
      intent: worked ? { ...intent, resume: { text: EDITED } } : intent,
    })!;
  }
  let step = next(ctx, m, c, p);
  const waitsForMore = !!m.intent.held || p.paused;
  if (c.pr?.state === 'merged' && m.intent.run_id && !guard(ctx, m, c, p)) {
    const run = ctx.repos.runs.get(m.intent.run_id);
    const op =
      run &&
      a.operation('merge:' + hash([c.project_id, c.id, run.result?.revision, c.pr.url, p.branch]));
    if (
      run &&
      op &&
      op.root_id === m.root_id &&
      op.fingerprint === m.scope_hash &&
      op.state !== 'confirmed' &&
      evidenceFor(ctx, c, run, p)?.mergedSha
    )
      a.operations.update(op.id, { state: 'confirmed' });
  }
  if (
    m.intent.not_before &&
    step.reason !== 'scheduled' &&
    step.reason !== 'missed' &&
    !guard(ctx, m, c, p) &&
    Date.parse(m.intent.not_before) <= Date.now()
  ) {
    const released = { ...m.intent };
    delete released.not_before;
    a.update(m.id, { intent: released });
    ctx.repos.cardEvents.create({
      card_id: c.id,
      actor: 'system',
      type: 'schedule_fired',
      payload: { occurrence: m.intent.not_before },
    });
  }
  if (step.reason === 'question' && m.intent.run_id) {
    const run = ctx.repos.runs.get(m.intent.run_id);
    if (run && (answerConvention(ctx, m, c, run) || letAgentDecide(ctx, m, c, run))) return;
  }
  if (
    ['decision', 'review'].includes(step.state) &&
    step.effect !== 'link' &&
    m.origin !== 'plan' &&
    m.intent.run_id &&
    standing(p) &&
    !waitsForMore &&
    !guard(ctx, m, c, p)
  ) {
    const run = ctx.repos.runs.get(m.intent.run_id);
    if (run && reworkOpenFindings(ctx, runService(ctx), c, run)) return;
  }
  if (
    step.state === 'decision' &&
    ['external_unknown', 'failed'].includes(step.reason) &&
    !waitsForMore &&
    !(owned(m, p) && runsUsedUp(ctx, c.id, last ?? null)) &&
    resume(ctx, m, c, p)
  )
    return;
  // Whatever still needs rework after that many runs is for the owner.
  if (
    step.state === 'decision' &&
    owned(m, p) &&
    [
      'failed',
      'tests_failed',
      'checks_failed',
      'review_findings',
      'findings_open',
      'open_points',
    ].includes(step.reason) &&
    runsUsedUp(ctx, c.id, last ?? null)
  )
    step = { state: 'decision', reason: 'run_limit' };
  if (step.reason === 'review_pending' && !step.effect && owned(m, p) && m.intent.run_id)
    retryReview(ctx, c, m.intent.run_id, m.owner);
  if (
    m.intent.run_id &&
    ['changed', 'expired', 'policy_changed', 'revoked', 'source_changed'].includes(step.reason)
  ) {
    const r = ctx.repos.runs.get(m.intent.run_id);
    if (r?.status === 'queued') runService(ctx).cancel(r.id, 'system');
  }
  if (step.effect === 'enqueue') {
    // A run is only made once there is a place for it, and what goes on comes before new cards.
    if (owned(m, p) && !hasPlace(ctx, m)) {
      record(ctx, m, { state: 'waiting', reason: 'project_limit' });
      return;
    }
    const again = m.intent.resume;
    if (owned(m, p)) confirmByStart(ctx, c.id, m.owner, 'durch die Automatik fortgesetzt');
    if (again) {
      const { resume: _, ...intent } = m.intent;
      a.update(m.id, { intent });
      const parent = last ?? ctx.repos.runs.listByCard(c.id).at(-1);
      runService(ctx).enqueue(c.id, {
        actor: 'system',
        mandate: true,
        ...(parent ? { parent, feedback: again.text } : {}),
        ...(again.person ? { byPerson: true } : {}),
      });
      return;
    }
    const reason = classifyOrder(ctx, m, c, p) as WorkReason | null;
    if (reason) {
      record(ctx, m, {
        state: reason === 'classification_running' ? 'waiting' : 'decision',
        reason,
      });
      return;
    }
    const service = runService(ctx);
    if (service.openRun(c.id)) throw conflict();
    if (m.origin === 'plan') dispatchStep(ctx, c, m);
    else {
      const parent = m.intent.parent_id ? ctx.repos.cards.get(m.intent.parent_id) : undefined;
      service.enqueue(c.id, {
        actor: 'system',
        mandate: true,
        trigger: {
          executor: parent?.agent_config.executor ?? p.executor ?? undefined,
          model: parent?.agent_config.model,
        },
      });
    }
  } else if (step.effect === 'merge') {
    const r = ctx.repos.runs.get(m.intent.run_id!)!;
    if (handsFree(p) && m.origin !== 'plan') {
      record(ctx, m, step);
      const { version } = m.intent;
      return async () => {
        await gitService(ctx).mergeHandsFree(c, r, p, () => {
          const current = a.get(id);
          const card = ctx.repos.cards.get(c.id);
          return (
            !!current &&
            !!card &&
            current.intent.run_id === r.id &&
            current.intent.version === version &&
            !current.intent.held &&
            active(current.intent) &&
            !guard(ctx, current, card, getPolicy(ctx, c.project_id))
          );
        });
        const current = a.get(id);
        if (current?.root_id === m.root_id && active(current.intent)) a.update(id, { due: now() });
      };
    }
    const key = 'merge:' + hash([c.project_id, c.id, r.result?.revision, c.pr?.url, p.branch]);
    if (a.operation(key)) {
      record(ctx, m, { state: 'decision', reason: 'merge_unverified' });
      return;
    }
    const op = a.operations.create({
      card_id: c.id,
      root_id: m.root_id,
      operation: key,
      state: 'pending',
      fingerprint: m.scope_hash,
    });
    record(ctx, m, step);
    const { version } = m.intent;
    return async () => {
      const result = await mergeApproved(ctx, c, r, p, () => {
        const current = a.get(id);
        const card = ctx.repos.cards.get(c.id);
        return (
          !!current &&
          !!card &&
          current.root_id === m.root_id &&
          current.intent.version === version &&
          !current.intent.held &&
          active(current.intent) &&
          !guard(ctx, current, card, getPolicy(ctx, c.project_id)) &&
          !parts(ctx, current, card, p, true)
        );
      });
      a.operations.update(op.id, {
        state:
          result.action === 'done' ||
          ['release_missing', 'release_unhealthy'].includes(result.reason)
            ? 'confirmed'
            : 'reconcile',
      });
      const current = a.get(id);
      if (current?.root_id === m.root_id && active(current.intent)) a.update(id, { due: now() });
    };
  }
  const i = record(ctx, m, step);
  if (step.effect === 'link') {
    const r = ctx.repos.runs.get(m.intent.run_id!)!;
    return async () => {
      await linkPull(ctx, c, r, p);
      a.update(id, { due: now() });
    };
  }
  if (step.effect === 'close' && i.run_id) {
    if (step.reason === 'merged') confirmByStart(ctx, c.id, m.owner, 'durch Merge bestätigt');
    followRun(ctx, c.id, i.run_id, 'done');
    scheduleFeedback(ctx, c, i.run_id);
  }
  if (
    p.mode === 'auto' &&
    p.goal === 'release' &&
    i.run_id &&
    ['release_missing', 'release_unhealthy'].includes(step.reason)
  ) {
    const r = ctx.repos.runs.get(i.run_id);
    if (r)
      return async () => {
        const { processRelease } = await import('./release.ts');
        await processRelease(ctx, c, r, p);
      };
  }
}

/** Whether the project has room for another run, and nothing that goes on waits for it. */
function hasPlace(ctx: AppContext, m: Mandate): boolean {
  const limit = ctx.repos.projects.get(m.project_id)!.defaults.max_parallel_runs ?? 1;
  const taken = ctx.repos.runs
    .listByStatus(['queued', 'claimed', 'preparing', 'running'])
    .filter((r) => {
      const card = ctx.repos.cards.get(r.card_id);
      return (
        card?.project_id === m.project_id &&
        card.id !== m.card_id &&
        !isParked(ctx, r) &&
        !setAside(ctx, r)
      );
    }).length;
  if (taken >= limit) return false;
  if (m.intent.resume || m.intent.run_id) return true;
  return !ctx.repos.automation
    .inProject(m.project_id)
    .some(
      ({ id, intent }) =>
        id !== m.id &&
        intent.resume &&
        !intent.held &&
        intent.state === 'waiting' &&
        ['queued', 'project_limit'].includes(intent.reason),
    );
}

/** A review without a result is repeated; if no agent can review, that is noted once. */
function retryReview(ctx: AppContext, card: Card, runId: string, owner: Actor) {
  const run = ctx.repos.runs.get(runId);
  if (!run || run.status !== 'succeeded') return;
  const review = reviewOf(ctx, card, run);
  if (review.state !== 'open') return;
  const service = runService(ctx);
  if (review.card_id && service.openRun(review.card_id)) return;
  let started = false;
  if (!review.card_id) return;
  try {
    // A reviewer only reads: whatever its shell left open is safe to repeat.
    confirmByStart(ctx, review.card_id, owner, 'durch die Automatik wiederholt');
    service.enqueue(review.card_id, { actor: 'system' });
    started = true;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
  }
  if (!started)
    ctx.repos.cardEvents.create({
      card_id: card.id,
      actor: 'system',
      type: REVIEW_UNAVAILABLE,
      payload: { run_id: run.id },
    });
}

// Every run and its operation receipt commit together. Network effects only follow
// the commit. A pending receipt is reconciled on the next sweep, never re-sent.
export function tick(ctx: AppContext, limit = 40) {
  for (const { project_id } of ctx.repos.automation.policies.list()) {
    try {
      atomically(ctx, () => {
        returnToReady(ctx, project_id);
        const found = nextPickup(ctx, project_id);
        if (!found) return;
        const { owner, policy, patch } = found;
        const card = Object.keys(patch).length
          ? updateCard(ctx, found.card.id, patch, 'system')
          : found.card;
        // The standing order of the owner is also the start of a card whose agent gave it back.
        confirmByStart(ctx, card.id, owner);
        create(ctx, card, owner, policy, 'user');
      });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
    }
  }
  for (const m of ctx.repos.automation.due(now(), limit)) {
    try {
      const send = atomically(ctx, () => advance(ctx, m.id));
      if (send)
        void send().catch(() => {
          /* The durable pending receipt blocks another send. */
        });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      const standingOrder = owned(m, getPolicy(ctx, m.project_id));
      const reason: WorkReason =
        error.code === 'automation.run_limit' ||
        (standingOrder && error.code === 'runs.daily_limit')
          ? 'run_limit'
          : standingOrder && error.code === 'automation.budget'
            ? 'order_budget'
            : standingOrder && error.code.startsWith('costs.')
              ? 'costs'
              : error.code.startsWith('costs.') || error.code === 'automation.budget'
                ? 'budget'
                : error.code === 'planning.capacity'
                  ? 'busy'
                  : error.code === 'planning.paused'
                    ? 'paused'
                    : error.code === 'planning.budget'
                      ? 'budget'
                      : error.code === 'planning.runner_unavailable' ||
                          // Models are those of the connected runners: without one there is none to choose.
                          (error.code === 'models.ineligible' &&
                            ctx.repos.runners.list().every((r) => r.status === 'offline'))
                        ? 'offline'
                        : error.code === 'planning.dependencies'
                          ? 'dependency'
                          : error.code === 'runs.external_unknown'
                            ? 'external_unknown'
                            : 'configuration';
      // No model to choose is usually one thing the owner can fix on the runner.
      const card = ctx.repos.cards.get(m.card_id);
      const lacking =
        standingOrder && card && reason === 'configuration' && error.code === 'models.ineligible'
          ? noRunner(
              ctx,
              { executor: card.agent_config.executor ?? getPolicy(ctx, m.project_id).executor },
              card,
            )
          : null;
      record(ctx, m, {
        state: ['dependency', 'budget', 'offline', 'busy', 'paused'].includes(reason)
          ? 'waiting'
          : 'decision',
        reason: lacking && lacking !== 'access_missing' ? lacking : reason,
      });
    }
  }
}

export function commissionPlan(
  ctx: AppContext,
  planId: string,
  actor: Actor,
  revision: number,
  policyVersion: number,
  operationId: string,
) {
  return atomically(ctx, () => {
    const plan = ctx.repos.plans.get(planId);
    if (!plan || plan.state !== 'started' || plan.current_revision !== revision) throw stale();
    const p = getPolicy(ctx, plan.project_id);
    if (
      !isOwner(ctx, actor) ||
      p.version !== policyVersion ||
      p.mode === 'off' ||
      p.mode === 'observe'
    )
      throw scopeError();
    const rev = readRevision(ctx.repos, plan.id, revision);
    const steps = ctx.repos.plans.stepsAt(rev.id);
    const root = newId();
    const key = 'plan:' + hash([actor, operationId]);
    const fingerprint = hash([planId, revision, policyVersion]);
    const a = ctx.repos.automation;
    const seen = a.operation(key);
    if (seen) {
      if (seen.fingerprint !== fingerprint) throw stale();
      return { count: steps.length };
    }
    for (const s of steps) {
      const c = s.card_id && ctx.repos.cards.get(s.card_id);
      if (!c || a.byCard(c.id) || ctx.repos.plans.attemptsOf(s.id).length) throw scopeError();
      create(ctx, c, actor, p, 'plan', undefined, root);
    }
    if (!steps[0]?.card_id) throw scopeError();
    a.operations.create({
      card_id: steps[0].card_id,
      root_id: root,
      operation: key,
      state: 'applied',
      fingerprint,
    });
    return { count: steps.length };
  });
}
