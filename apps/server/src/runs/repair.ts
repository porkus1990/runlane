/**
 * Automatic rework after red tests or red CI (P4-4): at most `defaults.repair_rounds` in a row,
 * only within the card's, project's and day's budget, and never counted as a clean result.
 */
import { foreignText } from '@runlane/prompts';
import type { Card, Project, Run } from '@runlane/shared';
import { addSystemComment } from '../board/system-comments.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { projectBudgetSpent } from './limits.ts';
import { followRun } from './movement.ts';
import type { RunService } from './service.ts';
import { automationState } from './settings.ts';
import { getPolicy, isManaged } from '../automation/store.ts';
import { handsFree } from '../automation/hands-free.ts';
import { isTransientFailure } from './retry.ts';

export const DEFAULT_REPAIR_ROUNDS = 2;
export const CHECKS_FAILED = 'checks_failed';
/** Card event of an automatic rework started by red CI, once per head commit. */
export const CI_REPAIR = 'ci_repair';
const OUTPUT_TAIL = 4000;

export type RepairSource = 'tests' | 'ci' | 'review' | 'conflict';

/** Nobody is asked in between, so the agent gets its result back by itself. */
export const reworksAlone = (ctx: AppContext, card: Card) =>
  isManaged(ctx, card.id) && handsFree(getPolicy(ctx, card.project_id));
export type RepairStop = 'off' | 'limit' | 'budget' | 'refused';

/** The automatic runs up to `run` since the last one a person or a column started. */
function chainOf(ctx: AppContext, card: Card, run: Run) {
  const queued = new Map(
    ctx.repos.cardEvents
      .listByCard(card.id)
      .flatMap((e) => (e.type === 'run_queued' ? [[e.payload.run_id, e.payload] as const] : [])),
  );
  const runs = ctx.repos.runs.listByCard(card.id).filter((r) => r.attempt <= run.attempt);
  const start = runs.findLastIndex((r) => {
    const payload = queued.get(r.id);
    return !payload?.uncounted || payload.person === true;
  });
  const chain = runs.slice(Math.max(0, start));
  return { chain, repairs: chain.flatMap((r) => queued.get(r.id)?.repair ?? []) };
}

function overBudget(ctx: AppContext, card: Card, project: Project, chain: Run[]): boolean {
  const spent = chain.reduce((sum, r) => sum + (r.usage?.cost_usd ?? 0), 0);
  const cardBudget = card.agent_config.max_cost_usd;
  if (cardBudget !== undefined && spent >= cardBudget) return true;
  return automationState(ctx).budget_exhausted || projectBudgetSpent(ctx, project);
}

/** A review may send its findings back once per chain (P4-5), without a person twice. */
export function reviewReworkAllowed(ctx: AppContext, card: Card, run: Run): boolean {
  const project = ctx.repos.projects.get(card.project_id)!;
  const { chain, repairs } = chainOf(ctx, card, run);
  const rounds = reworksAlone(ctx, card) ? 2 : 1;
  return (
    repairs.filter((r) => r === 'review').length < rounds && !overBudget(ctx, card, project, chain)
  );
}

/** Why the red result of `run` cannot be repaired automatically now, or `null`. */
function blocked(ctx: AppContext, card: Card, project: Project, run: Run): RepairStop | null {
  const managed = isManaged(ctx, card.id);
  const configured = project.defaults.repair_rounds ?? DEFAULT_REPAIR_ROUNDS;
  const rounds = managed ? Math.min(DEFAULT_REPAIR_ROUNDS, configured) : configured;
  if (rounds === 0) return 'off';
  const { chain, repairs } = chainOf(ctx, card, run);
  if (repairs.filter((r) => r !== 'review').length >= rounds) return 'limit';
  if (managed && run.result?.tests?.passed === false) {
    const tests = run.result.tests;
    if (isTransientFailure(tests.output) || infrastructure(tests.output ?? '')) return 'refused';
    if (
      chain.some(
        (prev) =>
          prev.id !== run.id &&
          prev.result?.revision === run.result?.revision &&
          prev.result?.tests?.passed === false &&
          prev.result.tests.command === tests.command &&
          prev.result.tests.output?.trim() === tests.output?.trim(),
      )
    )
      return 'limit';
  }
  return overBudget(ctx, card, project, chain) ? 'budget' : null;
}

const infrastructure = (reason: string) =>
  /\b(?:billing|spending limit|cancel+ed|timeout|timed out|quota|out of space|runner unavailable|no space left|service unavailable)\b/i.test(
    reason,
  );

/** Says clearly that the result is not clean. */
export function markRed(
  ctx: AppContext,
  card: Card,
  run: Run,
  source: RepairSource,
  why: RepairStop,
  detail: Record<string, string> = {},
): void {
  ctx.repos.cardEvents.create({
    card_id: card.id,
    actor: 'system',
    type: CHECKS_FAILED,
    payload: { run_id: run.id, source, stopped: why, ...detail },
  });
  addSystemComment(ctx, card.id, source === 'tests' ? 'repair.red_tests' : 'repair.red_ci', {
    why: { code: `repair.stop_${why}` },
  });
}

/** Queues the rework; `false` if the result has to stay red. */
function start(
  ctx: AppContext,
  runs: RunService,
  card: Card,
  project: Project,
  run: Run,
  source: RepairSource,
  feedback: string,
): RepairStop | null {
  const stop = blocked(ctx, card, project, run);
  if (stop) return stop;
  try {
    runs.enqueue(card.id, { actor: 'system', parent: run, feedback, repair: source });
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return 'refused';
  }
  if (source !== 'conflict')
    addSystemComment(
      ctx,
      card.id,
      source === 'tests' ? 'repair.started_tests' : 'repair.started_ci',
    );
  return null;
}

/** After a successful run whose tests failed. Returns whether a rework was queued. */
export function repairTests(ctx: AppContext, runs: RunService, card: Card, run: Run): boolean {
  const project = ctx.repos.projects.get(card.project_id)!;
  const tests = run.result?.tests;
  if (!tests || card.archived || project.archived) return false;
  const output = tests.output?.slice(-OUTPUT_TAIL) ?? '';
  const stop = start(
    ctx,
    runs,
    card,
    project,
    run,
    'tests',
    [
      `Der Testbefehl \`${tests.command}\` ist nach deinem Lauf fehlgeschlagen. Behebe die Ursache; ändere Tests nicht nur, damit sie grün werden.`,
      output ? foreignText(output) : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
  return stop === null;
}

/** The target branch moved on; the agent takes it over and the merge is tried again. */
export function repairConflict(
  ctx: AppContext,
  runs: RunService,
  card: Card,
  run: Run,
  base: string,
): boolean {
  const project = ctx.repos.projects.get(card.project_id)!;
  if (card.archived || project.archived || runs.openRun(card.id)) return false;
  const feedback = `Der Pull Request lässt sich nicht nach \`${base}\` mergen. Hole den aktuellen Stand von \`origin/${base}\` in deinen Branch (merge, kein rebase), löse die Konflikte und lass die Tests erneut laufen.`;
  return start(ctx, runs, card, project, run, 'conflict', feedback) === null;
}

/** A result without any tests: nothing would show that it may be merged. */
export function repairUntested(ctx: AppContext, runs: RunService, card: Card, run: Run): boolean {
  const project = ctx.repos.projects.get(card.project_id)!;
  if (card.kind !== 'code' || !run.result?.pr_url || run.result.tests) return false;
  if (card.archived || project.archived || !reworksAlone(ctx, card)) return false;
  const feedback =
    'Zu deinem Ergebnis fehlt ein Testnachweis. Führe die Tests des Projekts aus (gibt es keine, eine passende Prüfung wie Build, Typprüfung oder Lint) und melde Befehl und Ergebnis in `tests`.';
  return start(ctx, runs, card, project, run, 'tests', feedback) === null;
}

/** Why the red tests of `run` stay red (for the mark after `repairTests` said no). */
export function testStop(ctx: AppContext, card: Card, run: Run): RepairStop {
  const project = ctx.repos.projects.get(card.project_id)!;
  return blocked(ctx, card, project, run) ?? 'refused';
}

/** Red checks on the card's pull request; `head` is its head commit. */
export function repairCi(
  ctx: AppContext,
  runs: RunService,
  cardId: string,
  head: string,
  failed: readonly { name: string; url: string | null }[],
): void {
  const card = ctx.repos.cards.get(cardId);
  if (!card || card.archived || card.kind !== 'code') return;
  const project = ctx.repos.projects.get(card.project_id)!;
  if (project.defaults.ci_repair !== true && !reworksAlone(ctx, card)) return;
  if (project.archived || ctx.repos.columns.get(card.column_id)?.role === 'done') return;
  if (runs.openRun(card.id)) return;
  const history = ctx.repos.cardEvents.listByCard(card.id);
  if (
    history.some(
      (e) => (e.type === CI_REPAIR || e.type === CHECKS_FAILED) && e.payload.head === head,
    )
  )
    return;
  const run = ctx.repos.runs.listByCard(card.id).at(-1);
  if (run?.status !== 'succeeded') return;
  if (isManaged(ctx, card.id)) {
    // Neither a review of a different SHA nor a provider outage is a reason to edit code.
    if (!head || run.result?.revision !== head || card.pr?.state !== 'open') return;
    if (
      !failed.length ||
      failed.some((f) => isTransientFailure(f.name) || infrastructure(f.name))
    ) {
      markRed(ctx, card, run, 'ci', 'refused', { head });
      return;
    }
  }
  const list = failed
    .slice(0, 20)
    .map((c) => `- ${c.name.slice(0, 200)}${c.url ? ` ${c.url.slice(0, 500)}` : ''}`)
    .join('\n');
  const stop = start(
    ctx,
    runs,
    card,
    project,
    run,
    'ci',
    `Die CI des Pull Requests ist für den Commit ${head.slice(0, 12)} fehlgeschlagen. Behebe die Ursache.\n\n${foreignText(list)}`,
  );
  if (stop) {
    markRed(ctx, card, run, 'ci', stop, { head });
    followRun(ctx, card.id, run.id, 'pr_opened');
    return;
  }
  ctx.repos.cardEvents.create({
    card_id: card.id,
    actor: 'system',
    type: CI_REPAIR,
    payload: { run_id: run.id, head },
  });
}
