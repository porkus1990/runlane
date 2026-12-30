import { evidencePermitsHandoff, canIntegratePlan } from './plan-evidence.ts';
import { stepAccepted, stepReady } from './steps.ts';
import { acceptanceCriteria } from '@runlane/prompts';
import { isFinalStatus, type Card, type CardEvent, type Run } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import { gitService } from '../git/service.ts';
import { unresolved } from '../runs/external.ts';
import { evaluateHandsFree, handsFree } from './hands-free.ts';
import { criteriaDigest, evidenceFor, type Evidence } from './quality-evidence.ts';
import { releaseBlocked, releaseStatus } from './release.ts';
import { dependencies, getPolicy, guard, isManaged, reservedMicros, standing } from './store.ts';

export type QualityDecision = { action: 'done' | 'wait' | 'decision' | 'merge'; reason: string };
const decide = (reason: string): QualityDecision => ({ action: 'decision', reason });
const wait = (reason: string): QualityDecision => ({ action: 'wait', reason });
const done = (reason: string): QualityDecision => ({ action: 'done', reason });

/** A free-text criterion requires an actual acceptance. Only exact, named checks may
 * close an objective criterion automatically. Labels never become executable commands. */
function criteriaSatisfied(card: Card, run: Run, proof: Evidence, events: CardEvent[]) {
  if (!card.acceptance.trim()) return true;
  const accepted = events.some(
    (e) =>
      e.type === 'accepted' &&
      e.actor.startsWith('user:') &&
      e.payload.sha === proof.head &&
      e.payload.number === proof.number &&
      e.payload.base === proof.base &&
      e.payload.acceptance === card.acceptance &&
      !!run.finished_at &&
      e.created_at >= run.finished_at,
  );
  if (accepted) return true;
  const criteria = acceptanceCriteria(card.acceptance);
  // The prompt formatter drops headings, prose mixed with lists and items beyond 100.
  // Never silently accept a document with such omitted requirements.
  if (
    !criteria.length ||
    criteria.length !== card.acceptance.split('\n').filter((l) => l.trim()).length
  )
    return false;
  return criteria.every((text) => {
    const check = /^\[ci:([^\]]+)\]$/.exec(text);
    if (check) return proof.checks.includes(check[1]!);
    const browser = /^\[browser:([a-z0-9_-]+)\]$/.exec(text);
    if (browser && proof.browser && proof.browser.profile === browser[1]) {
      const age = Date.now() - Date.parse(proof.browser.testedAt);
      return (
        age >= 0 && age < 86_400_000 && !!run.started_at && proof.browser.testedAt >= run.started_at
      );
    }
    return false;
  });
}

function independentReview(
  ctx: AppContext,
  card: Card,
  run: Run,
  events: CardEvent[],
  proof: Evidence,
) {
  const request = events.findLast(
    (e) => e.type === 'review_requested' && e.payload.run_id === run.id,
  );
  if (!request) return decide('review_required');
  const id = String(request.payload.review_card_id);
  const review = ctx.repos.runs.listByCard(id).at(-1);
  if (review && !isFinalStatus(review.status)) return wait('review_pending');
  const result = events.findLast(
    (e) =>
      e.type === 'review_result' &&
      e.actor === 'system' &&
      e.payload.run_id === run.id &&
      e.payload.review_card_id === id,
  );
  if (
    !result ||
    review?.status !== 'succeeded' ||
    result.payload.review_run_id !== review.id ||
    result.payload.head !== proof.head ||
    result.payload.repo_id !== proof.repo_id ||
    result.payload.criteria !== criteriaDigest(card) ||
    !review.result?.findings
  )
    return decide('review_required');
  return review.result.findings.some((f) => f.severity !== 'minor')
    ? decide('review_findings')
    : null;
}

/** Pure read, shared by observation and execution. Spalte "Erledigt" and a model's
 * own verdict never substitute for independent evidence of a code change. */
export function evaluateQuality(
  ctx: AppContext,
  card: Card,
  run: Run,
  policy: AutomationPolicy,
): QualityDecision {
  const quality = evaluate(ctx, card, run, policy);
  // The standing order up to the pull request: checks that never start or a note of the agent
  // must not hide that only the merge is left.
  if (
    ['open_points', 'checks_pending'].includes(quality.reason) &&
    card.kind === 'code' &&
    card.pr &&
    policy.goal === 'pr' &&
    standing(policy) &&
    !ctx.repos.plans.stepForCard(card.id)
  )
    return evaluateHandsFree(ctx, card, run, false);
  return quality;
}

function evaluate(
  ctx: AppContext,
  card: Card,
  run: Run,
  policy: AutomationPolicy,
): QualityDecision {
  const project = ctx.repos.projects.get(card.project_id);
  if (
    !project ||
    project.archived ||
    card.archived ||
    run.card_id !== card.id ||
    ctx.repos.runs.listByCard(card.id).at(-1)?.id !== run.id ||
    run.status !== 'succeeded' ||
    !run.result
  )
    return decide('result_missing');
  const events = ctx.repos.cardEvents.listByCard(card.id);
  if (unresolved(events).length) return decide('external_unknown');
  if (
    (handsFree(policy) || (card.kind !== 'code' && standing(policy))) &&
    !ctx.repos.plans.stepForCard(card.id)
  )
    return evaluateHandsFree(ctx, card, run);
  if (run.result.missing || run.result.open_points?.length) return decide('open_points');
  if (run.result.completed === false) return decide('criteria_open');
  if (card.kind !== 'code') {
    if (
      !['action', 'research'].includes(card.kind) ||
      !run.result.completed ||
      !run.result.summary.trim()
    )
      return decide('result_missing');
    if (card.acceptance.trim()) return decide('criteria_open');
    if (
      card.kind === 'action' &&
      !events.some((e) => e.type === 'external_confirmed' && e.payload.run_id === run.id)
    )
      return decide('external_unknown');
    return done('result_confirmed');
  }
  if (!run.result.revision || !card.pr) return decide('pr_missing');
  if (card.pr.state === 'closed') return decide('pr_changed');
  if (run.result.tests?.passed === false) return decide('tests_failed');
  if (
    project.defaults.test_command &&
    (!run.result.tests || run.result.tests.command !== project.defaults.test_command)
  )
    return decide('tests_missing');
  if (card.pr.state === 'open' && card.pr.checks === 'failure') return decide('checks_failed');
  if (card.pr.state === 'open' && card.pr.checks === 'pending') return wait('checks_pending');
  const proof = evidenceFor(ctx, card, run, policy);
  if (!proof) {
    const seen = events.findLast((e) => e.type === 'automation.pull_verified');
    if (seen && seen.created_at >= (run.finished_at ?? run.created_at)) return decide('pr_changed');
    return wait('checks_pending');
  }
  if (!proof.checks.length) return decide('tests_missing');
  if (
    !criteriaSatisfied(card, run, proof, events) &&
    !stepAccepted(ctx, card, run.id) &&
    !evidencePermitsHandoff(ctx, card, run, policy, proof) &&
    !canIntegratePlan(ctx, card, run, policy)
  )
    return decide('criteria_open');
  if (policy.review || policy.goal !== 'pr' || card.agent_config.review_after_success) {
    const gate = independentReview(ctx, card, run, events, proof);
    if (gate) return gate;
  }
  if (policy.goal === 'pr') return done('pr_ready');
  if (proof.state === 'merged') {
    if (!proof.mergedSha) return decide('merge_unverified');
    if (policy.goal === 'merge') return done('merged');
    const status = releaseStatus(ctx, card, run, policy, proof);
    return status === 'released' ? done(status) : decide(status);
  }
  if (
    policy.mode !== 'auto' ||
    (policy.goal === 'release' && releaseBlocked(ctx, card.project_id)) ||
    !policy.repo_id ||
    !proof.scope ||
    !proof.protectedMerge ||
    project.defaults.four_eyes ||
    project.defaults.independent_approval
  )
    return decide('merge_forbidden');
  return { action: 'merge', reason: 'merge_ready' };
}

/** Caller durably reserves the operation before entering this method. A timeout is
 * reconciled from the provider. The service never falls back to the owner endpoint. */
export async function mergeApproved(
  ctx: AppContext,
  card: Card,
  run: Run,
  policy: AutomationPolicy,
  stillAllowed: () => boolean,
): Promise<QualityDecision> {
  const gate = () => {
    const fresh = ctx.repos.cards.get(card.id);
    const m = ctx.repos.automation.byCard(card.id);
    const activePolicy = getPolicy(ctx, card.project_id);
    const activeRun = ctx.repos.runs.get(run.id);
    return (
      !!fresh &&
      !!m &&
      !!activeRun &&
      m.intent.run_id === run.id &&
      isManaged(ctx, card.id) &&
      !guard(ctx, m, fresh, activePolicy) &&
      (m.origin === 'plan'
        ? !stepReady(ctx, fresh) &&
          (stepAccepted(ctx, fresh, run.id) ||
            canIntegratePlan(ctx, fresh, activeRun, activePolicy))
        : !dependencies(ctx, fresh)) &&
      (policy.budget_usd === null ||
        reservedMicros(ctx, m.root_id) <= Math.floor(policy.budget_usd * 1e6)) &&
      activePolicy.version === policy.version &&
      !policy.paused &&
      (!policy.valid_until || Date.parse(policy.valid_until) > Date.now()) &&
      stillAllowed() &&
      evaluateQuality(ctx, fresh, activeRun, activePolicy).action === 'merge'
    );
  };
  if (!gate()) return decide('merge_forbidden');
  try {
    await gitService(ctx).mergeByPolicy(card, run, policy, gate);
  } catch {
    return decide('merge_unverified');
  }
  const fresh = ctx.repos.cards.get(card.id);
  if (!fresh || fresh.pr?.state !== 'merged') return decide('merge_unverified');
  return evaluateQuality(ctx, fresh, run, policy);
}
