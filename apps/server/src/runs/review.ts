/** Automatic review (P4-5): what the review card is told, and where its findings go. */
import type { Actor, Card, ReviewFinding, Run } from '@runlane/shared';
import { REVIEW_FIELD, reviewHead } from '@runlane/runner-core/review';
import { criteriaDigest } from '../automation/quality-evidence.ts';
import { isManaged } from '../automation/store.ts';
import { renderSystemText, type SystemText } from '@runlane/shared';
import { addSystemComment } from '../board/system-comments.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { createCard } from '../board/cards.ts';
import { cardRef } from '../board/common.ts';
import { runRepo } from '../new-project/state.ts';
import { RESTRICTABLE } from './common.ts';
import { atomically } from './transitions.ts';
import { reviewReworkAllowed, reworksAlone } from './repair.ts';
import type { RunService } from './service.ts';

/** Card event of the review card: which run it looks at. Written only by the server. */
export const REVIEW_OF = 'review_of';
export const REVIEW_REQUESTED = 'review_requested';
export const REVIEW_RESULT = 'review_result';
/** Executors that can read the code with read-only tools. */
export const CODE_REVIEWERS = ['claude-code', 'fake'];

/** Fields and text of the review card when the reviewer gets the code. */
export function reviewRequest(run: Run, executor: string) {
  const head = run.result?.revision;
  if (!head || !CODE_REVIEWERS.includes(executor)) return null;
  const tests = run.result?.tests;
  return {
    fields: { runlane_read_only: true, [REVIEW_FIELD]: { head, run_id: run.id } },
    text: [
      'Prüfe den Code am Ende dieses Auftrags (Diff und Dateien) gegen die Aufgabe. Gib mit `report_result` ab und nenne jeden Befund in `findings` (severity blocker, major oder minor; file, line, title, detail). Ohne Befunde: `findings: []`.',
      tests
        ? `Testausgabe (\`${tests.command}\`, ${tests.passed ? 'bestanden' : 'fehlgeschlagen'}):\n${(tests.output ?? '').slice(-4000)}`
        : 'Es gibt keine Testausgabe.',
    ].join('\n\n'),
  };
}

const item = (f: ReviewFinding): SystemText => ({
  code: 'review.finding',
  params: {
    severity: f.severity,
    title: f.title,
    place: `${f.file}${f.line ? `:${f.line}` : ''}`,
    detail: f.detail.replace(/\n/g, '\n  '),
  },
});

export const isReview = (ctx: AppContext, cardId: string) =>
  ctx.repos.cardEvents.listByCard(cardId).some((e) => e.type === REVIEW_OF);

/** The card a review card looks at. */
export function reviewedCard(ctx: AppContext, cardId: string): Card | undefined {
  const origin = ctx.repos.cardEvents.listByCard(cardId).find((e) => e.type === REVIEW_OF);
  return origin && ctx.repos.cards.get(String(origin.payload.card_id));
}

/** Queues a second, read-only agent for the result of `run`; its findings come back to the card. */
export function requestReview(
  ctx: AppContext,
  runs: RunService,
  card: Card,
  run: Run,
  actor: Actor = 'system',
): string | null {
  const project = ctx.repos.projects.get(card.project_id)!;
  if (project.archived) return null;
  const ref = cardRef(project, card);
  const target = ctx.repos.columns
    .listByProject(project.id)
    .find((c) => c.role === 'backlog' && c.trigger?.on_enter !== 'start_run');
  if (!target) throw new Error('No backlog');
  const { review_after_success, model, ...settings } = card.agent_config;
  const wanted = review_after_success ?? 'same';
  let executor = wanted === 'same' ? run.executor : wanted;
  // Asked for by hand there is no setting to correct: take the reviewer that can.
  if (!review_after_success && !RESTRICTABLE.includes(executor ?? '')) executor = 'claude-code';
  if (!executor || !RESTRICTABLE.includes(executor)) {
    addSystemComment(ctx, card.id, 'review.needs_restricted_executor');
    return null;
  }
  const repo = runRepo(ctx, card);
  const code = repo ? reviewRequest(run, executor) : null;
  if (!code && isManaged(ctx, card.id) && actor === 'system') {
    addSystemComment(ctx, card.id, 'review.needs_restricted_executor');
    return null;
  }
  const report = createCard(
    ctx,
    project,
    {
      title: ('Review · ' + card.title).slice(0, 300),
      kind: 'research',
      column_id: target.id,
      labels: [ref, 'Review'],
      body: [
        code?.text ??
          'Prüfe den Ergebnisbericht zu ' +
            ref +
            ' anhand der Aufgabe. Den Code kannst du nicht einsehen: Nenne fehlende Nachweise und offene Punkte und stelle das klar.',
        card.body,
        card.acceptance,
        run.result?.summary,
        run.result?.pr_url,
        run.branch,
      ]
        .filter(Boolean)
        .join('\n\n'),
      ...(code && { fields: code.fields }),
      agent_config: {
        ...settings,
        model: executor === run.executor && model ? model : 'auto',
        tools: [],
        profile: 'reviewer',
        executor,
      },
    },
    'system',
  );
  ctx.repos.cardEvents.create({
    card_id: report.id,
    actor: 'system',
    type: REVIEW_OF,
    payload: {
      card_id: card.id,
      run_id: run.id,
      criteria: criteriaDigest(card),
      ...(code && repo && { repo_id: repo.id, head: run.result!.revision!, executor }),
    },
  });
  ctx.repos.cardEvents.create({
    card_id: card.id,
    actor,
    type: REVIEW_REQUESTED,
    payload: { run_id: run.id, review_card_id: report.id, ref: report.ref },
  });
  addSystemComment(ctx, card.id, 'review.requested', { ref: report.ref });
  runs.enqueue(report.id, { actor });
  return report.ref;
}

/** "Von Agent prüfen lassen": a person asks for the review of the latest result. */
export function reviewNow(ctx: AppContext, runs: RunService, card: Card, actor: Actor): string {
  const run = ctx.repos.runs.listByCard(card.id).at(-1);
  if (card.archived || run?.status !== 'succeeded' || isReview(ctx, card.id))
    throw new AppError(409, 'runs.nothing_to_review', 'Es gibt kein fertiges Ergebnis.');
  const asked = ctx.repos.cardEvents
    .listByCard(card.id)
    .findLast((e) => e.type === REVIEW_REQUESTED);
  if (asked && runs.openRun(String(asked.payload.review_card_id)))
    throw new AppError(409, 'runs.review_running', 'Ein Agent prüft das Ergebnis schon.');
  const ref = atomically(ctx, () => requestReview(ctx, runs, card, run, actor));
  if (!ref) throw new AppError(409, 'runs.nothing_to_review', 'Es gibt kein fertiges Ergebnis.');
  return ref;
}

/** A finished review reports into the card it reviewed. */
export function deliverReview(ctx: AppContext, runs: RunService, card: Card, run: Run): void {
  const origin = ctx.repos.cardEvents.listByCard(card.id).find((e) => e.type === REVIEW_OF);
  if (!origin) return;
  const target = ctx.repos.cards.get(String(origin.payload.card_id));
  const reviewed = ctx.repos.runs.get(String(origin.payload.run_id));
  if (!target || !reviewed || target.archived) return;
  const findings = run.result?.findings;
  if (findings?.length) {
    addSystemComment(ctx, target.id, 'review.findings', {
      count: findings.length,
      findings: findings.map(item),
    });
  } else if (findings) addSystemComment(ctx, target.id, 'review.clean');
  else if (run.result?.summary) {
    const rest = run.result.summary;
    addSystemComment(ctx, target.id, 'review.unstructured', undefined, { rest });
  } else addSystemComment(ctx, target.id, 'review.no_report');
  const inspected =
    !!origin.payload.head &&
    origin.payload.head === reviewed.result?.revision &&
    origin.payload.head === reviewHead(card.fields) &&
    card.fields.runlane_read_only === true &&
    card.kind === 'research' &&
    run.executor === origin.payload.executor &&
    origin.payload.repo_id === runRepo(ctx, card)?.id &&
    origin.payload.repo_id === runRepo(ctx, target)?.id &&
    origin.payload.criteria === criteriaDigest(target) &&
    CODE_REVIEWERS.includes(run.executor);
  ctx.repos.cardEvents.create({
    card_id: target.id,
    actor: 'system',
    type: REVIEW_RESULT,
    payload: {
      run_id: reviewed.id,
      review_card_id: card.id,
      review_run_id: run.id,
      findings: findings ?? null,
      ...(inspected && {
        head: origin.payload.head,
        repo_id: origin.payload.repo_id,
        criteria: origin.payload.criteria,
      }),
    },
  });

  if (!inspected && isManaged(ctx, target.id)) return;
  reworkFindings(ctx, runs, target, reviewed, findings ?? []);
}

/** Sends the serious findings of a review back to the agent. Returns whether a run was queued. */
function reworkFindings(
  ctx: AppContext,
  runs: RunService,
  target: Card,
  reviewed: Run,
  findings: readonly ReviewFinding[],
): boolean {
  const serious = findings.filter((f) => f.severity !== 'minor');
  const project = ctx.repos.projects.get(target.project_id)!;
  const rework = project.defaults.review_rework === true || reworksAlone(ctx, target);
  if (!serious.length || !rework || project.archived) return false;
  if (ctx.repos.columns.get(target.column_id)?.role === 'done' || runs.openRun(target.id))
    return false;
  // Only the state that was reviewed; a newer run has its own review.
  if (ctx.repos.runs.listByCard(target.id).at(-1)?.id !== reviewed.id) return false;
  if (!reviewReworkAllowed(ctx, target, reviewed)) return false;
  try {
    runs.enqueue(target.id, {
      actor: 'system',
      parent: reviewed,
      repair: 'review',
      feedback: `Eine Prüfung hat Befunde ergeben. Behebe sie oder begründe im Bericht, warum nicht.\n\n${serious.map((f) => renderSystemText('de', item(f))).join('\n')}`,
    });
    return true;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return false;
  }
}

/** Findings that were left on the card, e.g. because the automation was switched on later. */
export function reworkOpenFindings(
  ctx: AppContext,
  runs: RunService,
  card: Card,
  run: Run,
): boolean {
  if (card.kind !== 'code' || card.pr?.state !== 'open' || run.status !== 'succeeded') return false;
  const review = ctx.repos.cardEvents
    .listByCard(card.id)
    .findLast((e) => e.type === REVIEW_RESULT && e.payload.run_id === run.id);
  if (!review?.payload.head || review.payload.head !== run.result?.revision) return false;
  const findings = review.payload.findings;
  return (
    Array.isArray(findings) &&
    reworkFindings(ctx, runs, card, run, findings as readonly ReviewFinding[])
  );
}
