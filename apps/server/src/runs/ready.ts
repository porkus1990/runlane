/** Whether a card may start (PLAN 7.1). */
import { runRepo } from '../new-project/state.ts';
import type { Card, SystemCode, SystemText } from '@runlane/shared';
import { cardRef } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { missingForNewProject } from '../new-project/fields.ts';

export function primaryRepo(ctx: AppContext, projectId: string) {
  const repos = ctx.repos.projectRepos.listByProject(projectId);
  return repos.find((repo) => repo.primary) ?? repos[0] ?? null;
}

// A refused start has no run of its own. Preserve the attempt independently of translated comments.
export function recordBlockedStart(ctx: AppContext, card: Card) {
  ctx.repos.cardEvents.create({
    card_id: card.id,
    type: 'start_blocked',
    actor: 'system',
    payload: {},
  });
  ctx.events.publish({
    type: 'card.start_blocked',
    project_id: card.project_id,
    data: { card_id: card.id },
  });
}

/** Manual and column starts share validation. Only an explicit column rule may skip fields. */
export function prerequisites(ctx: AppContext, card: Card, requireFields = true) {
  const missing = requireFields ? missingFields(ctx, card) : [];
  return { missing, waiting: missing.length ? [] : openDependencies(ctx, card) };
}

/** German names of what is missing; empty if the card is complete. */
export function missingFields(ctx: AppContext, card: Card): string[] {
  const missing: string[] = [];
  if (card.title.trim() === '') missing.push('Titel');
  if (card.body.trim() === '') missing.push('Text');
  if (card.kind === 'code' && !runRepo(ctx, card)) missing.push('Repository');
  if (card.kind === 'new_project') missing.push(...missingForNewProject(ctx, card));
  return missing;
}

/** References of the cards this one still waits for; done means a column with role `done`. */
export function openDependencies(ctx: AppContext, card: Card): string[] {
  const project = ctx.repos.projects.get(card.project_id)!;
  return card.depends_on.flatMap((id) => {
    const other = ctx.repos.cards.get(id);
    if (!other) return [];
    const order = ctx.repos.automation.byCard(id)?.intent;
    if (
      order?.state === 'done' &&
      !(other.kind === 'code' && card.kind === 'code' && other.pr?.state !== 'merged')
    )
      return [];
    if (
      ctx.repos.columns.get(other.column_id)?.role === 'done' &&
      (!order || order.state === 'observed')
    )
      return [];
    return [cardRef(project, other)];
  });
}

const MISSING: Record<string, SystemCode> = {
  Titel: 'missing.title',
  Text: 'missing.body',
  Repository: 'missing.repository',
  'Projektname (Buchstaben, Ziffern, . _ -)': 'missing.project_name',
  'Git-Verbindung': 'missing.git_connection',
  'gültiger Besitzer': 'missing.owner',
  'Vorlagen-Repository (besitzer/name)': 'missing.template',
  'andere Vorlage (GitLab kann keine)': 'missing.gitlab_template',
};

/** An entry of `missing` as a system text; the fields of a new project stay as they are. */
export function missingText(name: string): SystemText {
  const code = MISSING[name];
  return code ? { code } : { code: 'missing.other', params: { name } };
}
