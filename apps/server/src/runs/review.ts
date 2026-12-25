/** Automatic review (P4-5): what the review card is told, and where its findings go. */
import type { Card, ReviewFinding, Run } from '@runlane/shared';
import { REVIEW_FIELD } from '@runlane/runner-core/review';
import { renderSystemText, type SystemText } from '@runlane/shared';
import { addSystemComment } from '../board/system-comments.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { followRun } from './movement.ts';
import { reviewReworkAllowed } from './repair.ts';
import type { RunService } from './service.ts';

/** Card event of the review card: which run it looks at. Written only by the server. */
export const REVIEW_OF = 'review_of';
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
  ctx.repos.cardEvents.create({
    card_id: target.id,
    actor: 'system',
    type: REVIEW_RESULT,
    payload: { run_id: reviewed.id, review_card_id: card.id, findings: findings ?? null },
  });

  const serious = findings?.filter((f) => f.severity !== 'minor') ?? [];
  const project = ctx.repos.projects.get(target.project_id)!;
  if (!serious.length || project.defaults.review_rework !== true || project.archived) return;
  if (ctx.repos.columns.get(target.column_id)?.role === 'done' || runs.openRun(target.id)) return;
  // Only the state that was reviewed; a newer run has its own review.
  if (ctx.repos.runs.listByCard(target.id).at(-1)?.id !== reviewed.id) return;
  if (!reviewReworkAllowed(ctx, target, reviewed)) return;
  try {
    runs.enqueue(target.id, {
      actor: 'system',
      parent: reviewed,
      repair: 'review',
      feedback: `Eine Prüfung hat Befunde ergeben. Behebe sie oder begründe im Bericht, warum nicht.\n\n${serious.map((f) => renderSystemText('de', item(f))).join('\n')}`,
    });
    followRun(ctx, target.id, reviewed.id, 'started');
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
  }
}
