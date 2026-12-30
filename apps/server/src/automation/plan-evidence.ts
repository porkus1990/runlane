import { createHash } from 'node:crypto';
import type { Card, Run, PlanStep, PlanHandoffEvidence } from '@runlane/shared';
import { planAcceptSchema } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import { assertRunKnowledgeCurrent } from '../planning/context.ts';
import { handoffGraph, requireHandoffInputs, validateHandoff } from '../planning/handoffs.ts';
import { authority, getPolicy, hash, isOwner, scopeHash, type Mandate } from './store.ts';
import { evidenceFor, permittedPaths, type Evidence } from './quality-evidence.ts';

// This is deliberately narrower than ordinary PR acceptance. A free-text
// criterion, extra deliverable or unknown path needs the named human reviewer.
export function objectiveHandoff(
  data: PlanStep,
  r: Run,
  p: AutomationPolicy,
  proof: Evidence,
  beforeMerge = false,
) {
  if (
    !p.handoff_ci ||
    p.mode !== 'auto' ||
    (!p.review && p.goal === 'pr') ||
    !p.repo_id ||
    !proof.scope ||
    proof.repo_id !== p.repo_id ||
    (beforeMerge
      ? proof.state !== 'open' || !proof.protectedMerge
      : proof.state !== 'merged' || !proof.mergedSha) ||
    !proof.paths?.length ||
    !permittedPaths(proof.paths, data.paths) ||
    !permittedPaths(proof.paths, p.paths) ||
    data.role !== 'developer' ||
    data.required_artifacts?.length ||
    r.result?.completed !== true ||
    r.result.revision !== proof.head ||
    !r.result.tests?.passed ||
    r.result.tests.command !== data.check_command ||
    r.result.findings?.length
  )
    return false;
  return (
    data.criteria.length > 0 &&
    data.criteria.every((text) => {
      const check = /^\[ci:([A-Za-z0-9._/-]+)\]$/.exec(text);
      return !!check && proof.checks.includes(check[1]!);
    })
  );
}

export function evidencePermitsHandoff(
  ctx: AppContext,
  c: Card,
  r: Run,
  p: AutomationPolicy,
  proof: Evidence,
  beforeMerge = false,
) {
  const step = ctx.repos.plans.stepForCard(c.id);
  const project = ctx.repos.projects.get(c.project_id);
  const order = ctx.repos.automation.byCard(c.id);
  return (
    !!step &&
    !!project &&
    c.kind === 'code' &&
    order?.origin === 'plan' &&
    order.intent.run_id === r.id &&
    !project.defaults.four_eyes &&
    !project.defaults.independent_approval &&
    ctx.repos.costs.hold(r.id)?.state === 'final' &&
    objectiveHandoff(step.data, r, p, proof, beforeMerge)
  );
}

// Authorization to request integration does not itself publish a handoff.
export function canIntegratePlan(ctx: AppContext, c: Card, r: Run, p: AutomationPolicy) {
  const proof = evidenceFor(ctx, c, r, p);
  const step = ctx.repos.plans.stepForCard(c.id);
  if (
    !step ||
    ctx.repos.plans.latestHandoff(step.id) ||
    !proof ||
    !evidencePermitsHandoff(ctx, c, r, p, proof, true)
  )
    return false;
  const attempt = ctx.repos.plans.attemptsOf(step.id).at(-1);
  if (!attempt || attempt.run_id !== r.id) return false;
  assertRunKnowledgeCurrent(ctx, r.id, c);
  requireHandoffInputs(handoffGraph(ctx, c.project_id, step.revision_id), step, attempt);
  return true;
}

// Verify a predetermined artifact locally, without trusting a self-reported
// test exit code. The exact bytes were committed in the approved plan.
export function pinnedHandoff(
  ctx: AppContext,
  c: Card,
  r: Run,
  p: AutomationPolicy,
): PlanHandoffEvidence | null {
  const project = ctx.repos.projects.get(c.project_id);
  const step = ctx.repos.plans.stepForCard(c.id);
  const m = ctx.repos.automation.byCard(c.id);
  if (
    !step ||
    !project ||
    m?.origin !== 'plan' ||
    m.intent.run_id !== r.id ||
    p.mode !== 'auto' ||
    !p.handoff_digest ||
    project.defaults.four_eyes ||
    project.defaults.independent_approval ||
    ctx.repos.costs.hold(r.id)?.state !== 'final' ||
    r.card_id !== c.id ||
    r.status !== 'succeeded' ||
    !r.result?.completed ||
    r.result.open_points?.length ||
    r.result.findings?.length ||
    r.result.missing ||
    r.result.tests?.passed === false ||
    ctx.repos.runs.listByCard(c.id).at(-1)?.id !== r.id
  )
    return null;
  const data = step.data;
  const content = r.result.summary;
  const sha256 = createHash('sha256').update(content).digest('hex');
  if (
    !(
      (data.role === 'planner' && c.kind === 'action') ||
      (data.role === 'tester' && c.kind === 'research')
    ) ||
    data.check_command !== 'runlane:sha256' ||
    data.criteria.length !== 1 ||
    data.criteria[0] !== '[sha256:' + sha256 + ']' ||
    data.required_artifacts?.length !== 1 ||
    !data.required_artifacts[0] ||
    !content.trim() ||
    content.length > 8000
  )
    return null;
  return {
    version: { type: 'source', source_version: step.revision_id + ':' + m.scope_hash },
    changed_paths: [],
    tests: [{ command: data.check_command, exit_code: 0 }],
    criteria: [{ criterion: data.criteria[0], evidence: sha256 }],
    artifacts: [{ path: data.required_artifacts[0], content, sha256 }],
    questions: [],
    risks: [],
  };
}

export function receiptCurrent(
  ctx: AppContext,
  c: Card,
  r: Run,
  handoffId: string,
  evidence: PlanHandoffEvidence,
) {
  const project = ctx.repos.projects.get(c.project_id);
  const a = ctx.repos.automation;
  const m = a.byCard(c.id);
  const op = a.operation('handoff:' + handoffId);
  const proof = evidenceFor(ctx, c, r, getPolicy(ctx, c.project_id));
  const p = getPolicy(ctx, c.project_id);
  return (
    !!project &&
    !!m &&
    isOwner(ctx, m.owner) &&
    m.intent.run_id === r.id &&
    m.intent.state === 'done' &&
    m.origin === 'plan' &&
    (c.kind === 'code'
      ? !!proof &&
        evidencePermitsHandoff(ctx, c, r, p, proof) &&
        ctx.repos.runs.listByCard(c.id).at(-1)?.id === r.id
      : !!pinnedHandoff(ctx, c, r, p)) &&
    op?.state === 'confirmed' &&
    !project.defaults.four_eyes &&
    !project.defaults.independent_approval &&
    (!p.valid_until || Date.parse(p.valid_until) > Date.now()) &&
    p.mode === 'auto' &&
    m.scope_hash === scopeHash(ctx, c, project) &&
    m.policy_hash === authority(ctx, c.project_id) &&
    op?.root_id === m.root_id &&
    op.fingerprint === hash([m.scope_hash, r.id, evidence])
  );
}

// Called inside the same transaction that closes the order, after the full
// quality decision including independent code review and all required parts.
export function publishHandoff(ctx: AppContext, m: Mandate, c: Card, r: Run, p: AutomationPolicy) {
  const { plans, automation, auditLog } = ctx.repos;
  const step = plans.stepForCard(c.id);
  const proof = evidenceFor(ctx, c, r, p);
  const pinned = pinnedHandoff(ctx, c, r, p);
  if (
    !step ||
    plans.latestHandoff(step.id) ||
    (!pinned && (!proof?.paths || !evidencePermitsHandoff(ctx, c, r, p, proof)))
  )
    return false;
  const attempt = plans.attemptsOf(step.id).at(-1);
  const rev = plans.revisions.get(step.revision_id);
  if (!attempt || attempt.run_id !== r.id || !rev) return false;
  requireHandoffInputs(handoffGraph(ctx, c.project_id, rev.id), step, attempt);
  assertRunKnowledgeCurrent(ctx, r.id, c);
  const content =
    proof &&
    JSON.stringify({
      policy: p.version,
      base: proof.baseSha,
      head: proof.head,
      merge: proof.mergedSha,
      checks: step.data.criteria,
    });
  const parsed = planAcceptSchema.safeParse({
    revision: rev.revision,
    operation_id: m.id,
    run_id: r.id,
    step: step.key,
    handoff:
      pinned ??
      (proof &&
        content && {
          version: { type: 'commit', base_sha: proof.baseSha, head_sha: proof.head },
          changed_paths: proof.paths,
          tests: [{ command: step.data.check_command, exit_code: 0 }],
          criteria: step.data.criteria.map((criterion) => ({ criterion, evidence: proof.head })),
          artifacts: [
            {
              path: 'runlane-ci.json',
              content,
              sha256: createHash('sha256').update(content).digest('hex'),
            },
          ],
          questions: [],
          risks: [],
        }),
  });
  const evidence = parsed.data?.handoff;
  if (!evidence) return false;
  validateHandoff(ctx, step, r, evidence);
  const handoff = plans.handoffs.create({
    step_id: step.id,
    attempt_id: attempt.id,
    version: 1,
    released_by: 'system',
    published: true,
    evidence,
  });
  plans.attempts.update(attempt.id, { accepted_by: 'system', accepted_at: handoff.created_at });
  automation.operations.create({
    card_id: c.id,
    root_id: m.root_id,
    operation: 'handoff:' + handoff.id,
    state: 'confirmed',
    fingerprint: hash([m.scope_hash, r.id, evidence]),
  });
  auditLog.create({
    actor: 'system',
    action: 'automation.handoff',
    target: r.id,
    details: { handoff_id: handoff.id, policy: p.version },
  });
  return true;
}
