/**
 * "Up to the target branch without me": the owner lets Runlane merge once the tests of the agent
 * are green. Stricter rules (paths, a protected merge, checks of the host) stay the default; this
 * is a separate, explicit choice in the rules of a project.
 */
import type { Card, CardEvent, Run } from '@runlane/shared';
import { isFinalStatus } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import type { QualityDecision } from './quality.ts';

export const handsFree = (p: AutomationPolicy) =>
  p.mode === 'auto' && p.goal === 'merge' && p.trust_tests === true;

export const MERGE_FAILED = 'automation.merge_failed';
export const PULL_SETTLED = 'automation.pull_settled';

const decide = (reason: string): QualityDecision => ({ action: 'decision', reason });
const wait = (reason: string): QualityDecision => ({ action: 'wait', reason });

/** GitHub needs a moment before the checks of a fresh commit show up. */
const CHECKS_APPEAR_MS = 60_000;
/** A failed attempt is repeated by itself, but not on every sweep. */
const RETRY_MS = 10 * 60_000;

/** The reason of an attempt that failed a short while ago. */
function recentFailure(events: CardEvent[], run: Run): string | null {
  const last = events.findLast((e) => e.type === MERGE_FAILED && e.payload.run_id === run.id);
  if (!last || Date.now() - Date.parse(last.created_at) > RETRY_MS) return null;
  return String(last.payload.reason);
}

const attempt = (events: CardEvent[], run: Run): QualityDecision => {
  const failed = recentFailure(events, run);
  if (!failed) return { action: 'merge', reason: 'merge_ready' };
  return failed === 'checks_pending' ? wait(failed) : decide(failed);
};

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

/** Whether pull requests named by the last run are still to be merged or closed, and how it goes. */
export function pullStepsDecision(ctx: AppContext, card: Card, run: Run): QualityDecision | null {
  if (card.kind === 'code' || !isFinalStatus(run.status)) return null;
  if (!openPullSteps(ctx, card, run).length) return null;
  return attempt(ctx.repos.cardEvents.listByCard(card.id), run);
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
  if (card.kind !== 'code')
    return result.completed && result.summary.trim()
      ? { action: 'done', reason: 'result_confirmed' }
      : decide('result_missing');
  const { pr } = card;
  if (!pr)
    return result.completed && result.no_changes
      ? { action: 'done', reason: 'result_confirmed' }
      : decide('pr_missing');
  if (pr.state === 'merged') return { action: 'done', reason: 'merged' };
  if (pr.state === 'closed' || !result.revision) return decide('pr_changed');
  const defaults = ctx.repos.projects.get(card.project_id)!.defaults;
  if (merge && (defaults.four_eyes || defaults.independent_approval))
    return decide('merge_forbidden');
  if (result.tests?.passed === false) return decide('tests_failed');
  if (pr.checks === 'failure') return decide('checks_failed');
  if (pr.checks === 'pending') return wait('checks_pending');
  if (!result.tests && pr.checks !== 'success') return decide('tests_missing');
  if (
    pr.checks === 'none' &&
    Date.now() - Date.parse(run.finished_at ?? run.created_at) < CHECKS_APPEAR_MS
  )
    return wait('checks_pending');
  const events = ctx.repos.cardEvents.listByCard(card.id);
  const asked = events.findLast(
    (e) => e.type === 'review_requested' && e.payload.run_id === run.id,
  );
  const review = asked && ctx.repos.runs.listByCard(String(asked.payload.review_card_id)).at(-1);
  if (review && !isFinalStatus(review.status)) return wait('review_pending');
  // Findings went back to the agent as often as allowed; what is left is noted on the card.
  if (review?.result?.findings?.some((f) => f.severity === 'blocker'))
    return decide('review_findings');
  if (!merge) return decide('merge_yours');
  return attempt(events, run);
}
