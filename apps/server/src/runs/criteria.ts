/**
 * Acceptance criteria (P4-6): the agent says for each one whether it is met; nothing is ever
 * ticked off automatically. A suggestion run only proposes criteria for a person to take over.
 */
import { acceptanceCriteria, foreignText, isForeignCard } from '@runlane/prompts';
import type { Actor, Card, CriterionResult, Run } from '@runlane/shared';
import { addComment, createCard } from '../board/cards.ts';
import { cardRef } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import type { RunService } from './service.ts';

export const CRITERIA_RESULT = 'criteria_result';
/** Card event of the suggestion card: whose criteria it proposes. */
export const CRITERIA_FOR = 'criteria_for';
export const CRITERIA_SUGGESTED = 'criteria_suggested';

const STATUS_TEXT = { not_met: 'nicht erfüllt', unclear: 'unklar' } as const;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** One entry per criterion of the card; without an answer it is `unclear`. */
function evaluate(criteria: readonly string[], reported: readonly CriterionResult[]) {
  return criteria.map((text, i) => {
    const found =
      reported.find((r) => r.index === i + 1) ??
      reported.find((r) => r.index === undefined && r.text !== undefined && same(r.text, text));
    return {
      index: i + 1,
      text,
      status: found?.status ?? ('unclear' as const),
      evidence: found?.evidence ?? null,
    };
  });
}

/** After a successful run: keeps the answers and says clearly what is not met. */
export function checkCriteria(ctx: AppContext, card: Card, run: Run): void {
  const criteria = acceptanceCriteria(card.acceptance);
  if (!criteria.length) return;
  const results = evaluate(criteria, run.result?.criteria ?? []);
  ctx.repos.cardEvents.create({
    card_id: card.id,
    actor: 'system',
    type: CRITERIA_RESULT,
    payload: { run_id: run.id, criteria: results },
  });
  const open = results.flatMap((r) =>
    r.status === 'met'
      ? []
      : [
          `- ${r.index}. ${r.text}: ${STATUS_TEXT[r.status]}${r.evidence ? ` (${r.evidence})` : ''}`,
        ],
  );
  if (!open.length) return;
  addComment(
    ctx,
    card.id,
    {
      kind: 'comment',
      body: `Akzeptanzkriterien nicht alle erfüllt (${open.length} von ${results.length}):\n\n${open.join('\n')}`.slice(
        0,
        20_000,
      ),
    },
    'system',
  );
}

/** Creates the research card whose run proposes criteria for `card`. */
export function suggestCriteria(
  ctx: AppContext,
  runs: RunService,
  card: Card,
  executor: string,
  actor: Actor,
) {
  const project = ctx.repos.projects.get(card.project_id)!;
  const pending = ctx.repos.cardEvents
    .listByCard(card.id)
    .findLast((e) => e.type === 'criteria_requested');
  if (pending && runs.openRun(String(pending.payload.suggestion_card_id))) {
    throw new AppError(409, 'runs.criteria_pending', 'Ein Vorschlag wird bereits erarbeitet.');
  }
  const column = ctx.repos.columns
    .listByProject(project.id)
    .find((c) => c.role === 'backlog' && c.trigger?.on_enter !== 'start_run');
  if (!column) throw new AppError(409, 'runs.no_backlog', 'Es fehlt eine Backlog-Spalte.');
  const ref = cardRef(project, card);
  const task = `${card.title}\n\n${card.body || '(keine Beschreibung)'}`;
  const suggestion = createCard(
    ctx,
    project,
    {
      title: `Kriterien · ${card.title}`.slice(0, 300),
      kind: 'research',
      column_id: column.id,
      labels: [ref, 'Kriterien'],
      body: [
        `Schlage prüfbare Akzeptanzkriterien für die Aufgabe ${ref} vor. Setze nichts um und ändere nichts. Gib mit \`report_result\` ab: \`suggested_criteria\` mit einem Kriterium je Eintrag.`,
        isForeignCard(card) ? foreignText(task) : task,
      ].join('\n\n'),
      fields: { runlane_read_only: true, runlane_report_only: true },
      agent_config: { executor, model: 'auto', tools: [] },
    },
    actor,
  );
  ctx.repos.cardEvents.create({
    card_id: suggestion.id,
    actor: 'system',
    type: CRITERIA_FOR,
    payload: { card_id: card.id },
  });
  ctx.repos.cardEvents.create({
    card_id: card.id,
    actor,
    type: 'criteria_requested',
    payload: { suggestion_card_id: suggestion.id },
  });
  const run = runs.enqueue(suggestion.id, { actor });
  return { card_id: suggestion.id, run_id: run.id };
}

/** A finished suggestion run is shown at the card; its acceptance text stays untouched. */
export function deliverSuggestion(ctx: AppContext, card: Card, run: Run): void {
  const origin = ctx.repos.cardEvents.listByCard(card.id).find((e) => e.type === CRITERIA_FOR);
  if (!origin) return;
  const target = ctx.repos.cards.get(String(origin.payload.card_id));
  const criteria = run.result?.suggested_criteria;
  if (!target || target.archived) return;
  ctx.repos.cardEvents.create({
    card_id: target.id,
    actor: 'system',
    type: CRITERIA_SUGGESTED,
    payload: { run_id: run.id, suggestion_card_id: card.id, criteria: criteria ?? null },
  });
  addComment(
    ctx,
    target.id,
    {
      kind: 'comment',
      body: criteria?.length
        ? `Vorschlag für Akzeptanzkriterien (nicht übernommen):\n\n${criteria.map((c) => `- ${c}`).join('\n')}`.slice(
            0,
            20_000,
          )
        : 'Der Lauf hat keine Kriterien vorgeschlagen.',
    },
    'system',
  );
}
