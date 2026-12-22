import type { Card, KnowledgeVersion, PlanReference } from '@werkbank/shared';
import type { Repositories } from '@werkbank/db';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';

export const knowledgeFrom = (entries: KnowledgeVersion[]): PlanReference[] =>
  entries.map(({ entry_id, version }) => ({ entry_id, version }));

export function latestKnowledge(history: KnowledgeVersion[]) {
  // Repository returns highest versions first.
  const unique = new Map<string, KnowledgeVersion>();
  for (const entry of history) if (!unique.has(entry.entry_id)) unique.set(entry.entry_id, entry);
  return [...unique.values()];
}

export function validKnowledge(entry: KnowledgeVersion, now: string) {
  return (
    entry.status === 'confirmed' &&
    (!entry.content.valid_from || now >= entry.content.valid_from) &&
    (!entry.content.valid_until || now < entry.content.valid_until)
  );
}

export function knowledgeConflicts(entries: KnowledgeVersion[]) {
  const groups = new Map<string, KnowledgeVersion[]>();
  for (const entry of entries) {
    const key = entry.content.type + ':' + entry.content.title.normalize('NFKC').toLowerCase();
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  return [...groups.values()].filter(
    (group) => new Set(group.map((entry) => entry.content.text)).size > 1,
  );
}

export function resolveKnowledge(
  repos: Repositories,
  project: string,
  selected: PlanReference[] = [],
) {
  const now = new Date().toISOString();
  const current = latestKnowledge(
    repos.knowledge.history(project).filter((entry) => entry.status !== 'unverified'),
  ).filter((entry) => entry.content.visibility === 'project' && validKnowledge(entry, now));
  const required = current.filter((entry) => entry.content.mandatory);
  const missing = selected.filter(
    (reference) =>
      !current.some(
        (entry) => entry.entry_id === reference.entry_id && entry.version === reference.version,
      ),
  );
  if (missing.length) {
    throw new AppError(
      422,
      'planning.knowledge_stale',
      'Welche gültige Wissensversion soll verwendet werden?',
      { refs: missing },
    );
  }

  const applicable = new Set([
    ...required.map((entry) => entry.entry_id),
    ...selected.map((entry) => entry.entry_id),
  ]);
  const entries = current
    .filter((entry) => applicable.has(entry.entry_id))
    .sort((a, b) => a.entry_id.localeCompare(b.entry_id));
  const conflicts = knowledgeConflicts(entries);
  if (conflicts.length) {
    throw new AppError(
      422,
      'planning.knowledge_conflict',
      'Welche der widersprüchlichen Regeln soll gelten?',
      { conflicts: conflicts.map(knowledgeFrom) },
    );
  }
  // Bytes provide a conservative bound before the selected model tokenizes the text.
  if (
    entries.reduce((bytes, entry) => bytes + Buffer.byteLength(entry.content.text) + 300, 0) >
    16_000
  ) {
    throw new AppError(
      422,
      'planning.knowledge_budget',
      'Welche Vorgabe kann gekürzt oder weggelassen werden?',
      { refs: knowledgeFrom(entries) },
    );
  }
  return entries;
}

export function runKnowledgeEntries(ctx: AppContext, card: Card) {
  const step = ctx.repos.plans.stepForCard(card.id);
  const revision = step && ctx.repos.plans.revisions.get(step.revision_id);
  return resolveKnowledge(ctx.repos, card.project_id, revision?.resolved_refs);
}

export function assertRunKnowledgeCurrent(ctx: AppContext, runId: string, card?: Card) {
  const target = card ?? ctx.repos.cards.get(ctx.repos.runs.get(runId)?.card_id ?? '');
  if (!target) return;
  const before = ctx.repos.runKnowledge.byRun(runId)?.refs ?? [];
  const after = knowledgeFrom(runKnowledgeEntries(ctx, target));
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new AppError(
      409,
      'planning.knowledge_stale',
      'Das Projektwissen hat sich geändert. Prüfe den Kontext und starte einen neuen Lauf.',
    );
  }
}
