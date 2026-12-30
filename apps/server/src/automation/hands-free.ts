/**
 * "Up to the target branch without me": the owner lets Runlane merge once the tests of the agent
 * are green. Stricter rules (paths, a protected merge, checks of the host) stay the default; this
 * is a separate, explicit choice in the rules of a project.
 */
import type { Card, CardEvent, ReviewFinding, Run } from '@runlane/shared';
import { isFinalStatus } from '@runlane/shared';
import type { WorkReason } from '@runlane/shared/work-state';
import type { AutomationPolicy } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import type { QualityDecision } from './quality.ts';
import { NOT_COMPLETED } from '../runs/common.ts';
import { zeroPoint } from './owner.ts';

export const handsFree = (p: AutomationPolicy) =>
  p.mode === 'auto' && p.goal === 'merge' && p.trust_tests === true;

export const MERGE_FAILED = 'automation.merge_failed';
export const PULL_SETTLED = 'automation.pull_settled';

const decide = (reason: WorkReason): QualityDecision => ({ action: 'decision', reason });
const wait = (reason: WorkReason): QualityDecision => ({ action: 'wait', reason });

/** GitHub needs a moment before the checks of a fresh commit show up. */
const CHECKS_APPEAR_MS = 60_000;
/** A failed attempt is repeated by itself, but not on every sweep. */
const RETRY_MS = 10 * 60_000;

/** A merge that keeps failing is tried this often, then the owner looks. */
export const MERGE_ATTEMPTS = 3;
/** Looks at checks that do not end, one every `RETRY_MS`: about half a day. */
const CHECK_WAITS = 72;
/** A review without a usable result is repeated this often. */
export const REVIEW_ATTEMPTS = 3;
const REVIEW_LIMIT_WAITS = 20;

/**
 * What a finished review found. A reviewer that could not finish its task still counts if it found
 * something serious; without such a finding its silence proves nothing.
 */
export function reviewFindings(run: Run): readonly ReviewFinding[] | undefined {
  const findings = run.result?.findings;
  if (run.status === 'succeeded') return findings;
  if (run.exit_reason !== NOT_COMPLETED) return undefined;
  return findings?.some((f) => f.severity !== 'minor') ? findings : undefined;
}

/** Whether to merge now, later, or not at all, after the failed attempts since the owner acted. */
function attempt(ctx: AppContext, card: Card, run: Run): QualityDecision {
  const since = zeroPoint(ctx, card.id);
  const tries = ctx.repos.cardEvents
    .listByCard(card.id)
    .filter((e: CardEvent) => e.type === MERGE_FAILED && e.payload.run_id === run.id)
    .filter((e) => e.created_at >= since);
  const last = tries.at(-1);
  // Checks that still run are no failed attempt, but nobody waits for them for ever.
  const failed = tries.filter((e) => e.payload.reason !== 'checks_pending');
  if (!last) return { action: 'merge', reason: 'merge_ready' };
  const reason = String(last.payload.reason);
  // Waiting does not mend these.
  if (reason === 'pr_changed' || reason === 'repository') return decide(reason);
  const recent = Date.now() - Date.parse(last.created_at) <= RETRY_MS;
  if (reason === 'checks_pending' && tries.length - failed.length >= CHECK_WAITS)
    return decide('merge_failed');
  if (reason === 'checks_pending')
    return recent ? wait(reason) : { action: 'merge', reason: 'merge_ready' };
  if (failed.length >= MERGE_ATTEMPTS)
    return decide(
      reason === 'merge_conflict' || reason === 'checks_failed' ? reason : 'merge_failed',
    );
  // The next attempt comes by itself: nothing for the owner yet.
  return recent ? wait('merge_ready') : { action: 'merge', reason: 'merge_ready' };
}

export type PullStep = NonNullable<NonNullable<Run['result']>['pull_requests']>[number];

/**
 * Pull requests the agent named to be merged or closed. Only those the card itself names count, so
 * that a report can never reach further than the task.
 */
export function openPullSteps(ctx: AppContext, card: Card, run: Run): PullStep[] {
  const text = [card.title, card.body, card.acceptance, JSON.stringify(card.fields)].join('\n');
  const named = new Set(
    [...text.matchAll(/(?:#|\/pull\/)(\d{1,9})(?!\d)/g)].map((match) => Number(match[1])),
  );
  const events = ctx.repos.cardEvents.listByCard(card.id);
  return (run.result?.pull_requests ?? []).filter(
    (step) =>
      named.has(step.number) &&
      !events.some(
        (e) =>
          e.type === PULL_SETTLED &&
          e.payload.run_id === run.id &&
          e.payload.number === step.number &&
          e.payload.repo === (step.repo ?? null),
      ),
  );
}

/** The project wants a second person to approve: no merge without one. */
function needsSecondPerson(ctx: AppContext, card: Card): boolean {
  const { four_eyes, independent_approval } = ctx.repos.projects.get(card.project_id)!.defaults;
  return !!(four_eyes || independent_approval);
}

/** Whether pull requests named by the last run are still to be merged or closed, and how it goes. */
export function pullStepsDecision(ctx: AppContext, card: Card, run: Run): QualityDecision | null {
  if (card.kind === 'code' || !isFinalStatus(run.status)) return null;
  const steps = openPullSteps(ctx, card, run);
  if (!steps.length) return null;
  if (steps.some((s) => s.action === 'merge') && needsSecondPerson(ctx, card))
    return decide('merge_forbidden');
  return attempt(ctx, card, run);
}

/**
 * `merge`: whether Runlane may merge itself. Otherwise a finished pull request is handed to the
 * owner, whose merge closes the card.
 */
export function evaluateHandsFree(
  ctx: AppContext,
  card: Card,
  run: Run,
  merge = true,
): QualityDecision {
  const result = run.result;
  if (run.status !== 'succeeded' || !result) return decide('result_missing');
  if (result.completed === false || result.missing) return decide('open_points');
  if (result.criteria?.some((c) => c.status === 'not_met')) return decide('criteria_open');
  // Whatever its type: a card with an open pull request is not done before the merge.
  if (card.kind !== 'code' && card.pr?.state !== 'open')
    return result.completed && result.summary.trim()
      ? { action: 'done', reason: 'result_confirmed' }
      : decide('result_missing');
  const { pr } = card;
  if (!pr)
    // A pull request it names but that could not be linked is not merged yet.
    return result.completed && result.no_changes && !result.pull_requests?.length
      ? { action: 'done', reason: 'result_confirmed' }
      : decide('pr_missing');
  if (pr.state === 'merged') return { action: 'done', reason: 'merged' };
  if (pr.state === 'closed' || !result.revision) return decide('pr_changed');
  if (merge && needsSecondPerson(ctx, card)) return decide('merge_forbidden');
  if (result.tests?.passed === false) return decide('tests_failed');
  if (pr.checks === 'failure') return decide('checks_failed');
  if (pr.checks === 'pending') return wait('checks_pending');
  const project = ctx.repos.projects.get(card.project_id)!;
  const command = project.defaults.test_command;
  if (
    (!result.tests && pr.checks !== 'success') ||
    (command && result.tests && result.tests.command !== command)
  )
    return decide('tests_missing');
  if (
    pr.checks === 'none' &&
    Date.now() - Date.parse(run.finished_at ?? run.created_at) < CHECKS_APPEAR_MS
  )
    return wait('checks_pending');
  const review = reviewOf(ctx, card, run);
  if (review.state === 'open') return wait('review_pending');
  if (review.state === 'unavailable') return decide('unreviewed');
  // Findings went back to the agent as often as allowed; what is left is for the owner.
  if (review.findings.some((f) => f.severity === 'blocker')) return decide('review_findings');
  if (review.findings.some((f) => f.severity === 'major')) return decide('findings_open');
  if (!merge) return decide('merge_yours');
  return attempt(ctx, card, run);
}

/** Card event: no agent can review the result of this run. */
export const REVIEW_UNAVAILABLE = 'automation.review_unavailable';

/**
 * The review of a run: still to come (`open`, also after a failed try), not to be had, or its
 * findings. A review without a result never counts as passed.
 */
export function reviewOf(
  ctx: AppContext,
  card: Card,
  run: Run,
): {
  state: 'open' | 'unavailable' | 'done';
  findings: readonly ReviewFinding[];
  card_id?: string;
} {
  const events = ctx.repos.cardEvents.listByCard(card.id);
  const asked = events.findLast(
    (e) => e.type === 'review_requested' && e.payload.run_id === run.id,
  );
  const refused = events.some((e) => e.type === REVIEW_UNAVAILABLE && e.payload.run_id === run.id);
  const none = { findings: [] };
  if (!asked) return { state: refused ? 'unavailable' : 'done', ...none };
  const card_id = String(asked.payload.review_card_id);
  const runs = ctx.repos.runs.listByCard(card_id);
  const last = runs.at(-1);
  if (last && !isFinalStatus(last.status)) return { state: 'open', card_id, ...none };
  const findings = last && reviewFindings(last);
  if (findings) return { state: 'done', findings, card_id };
  // Waiting for a usage limit is no attempt, but it must not go on for ever either.
  const limited = runs.filter((r) => r.exit_reason === 'usage_limit').length;
  const over = refused || runs.length - limited >= REVIEW_ATTEMPTS || limited >= REVIEW_LIMIT_WAITS;
  return { state: over ? 'unavailable' : 'open', card_id, ...none };
}
