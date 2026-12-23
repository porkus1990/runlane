import type { Card } from './entities/card.ts';
import type { ProjectRepo } from './entities/project-repo.ts';

type Source = Pick<
  Card,
  'agent_config' | 'title' | 'body' | 'acceptance' | 'labels' | 'kind' | 'pr' | 'external_ref'
>;

/** Only compare names of repositories attached to this project. Never turn prose into a remote URL. */
export function cardRepository(card: Source, repos: ProjectRepo[]): ProjectRepo | null {
  const primary = repos.find((r) => r.primary) ?? repos[0] ?? null;
  if (card.kind !== 'code') return primary;
  const id = card.agent_config.repo_id;
  if (id) return repos.find((r) => r.id === id) ?? null;
  if (repos.length < 2) return primary;
  const issue = card.external_ref;
  if (issue?.provider === 'github' && issue.type === 'issue') {
    const name = issue.id.split('#')[0]?.toLowerCase();
    return (
      repos.find(
        (r) => r.provider === 'github' && (r.owner + '/' + r.name).toLowerCase() === name,
      ) ?? primary
    );
  }
  if (card.pr) {
    const path = new URL(card.pr.url).pathname.toLowerCase();
    const linked = repos.filter((r) =>
      path.startsWith(('/' + r.owner + '/' + r.name + '/').toLowerCase()),
    );
    if (linked.length === 1) return linked[0]!;
    return null;
  }
  // Match whole identifiers. FOOD-41 and food-app must never match "food".
  const text = [card.title, card.body, card.acceptance, ...card.labels].join('\n').toLowerCase();
  const names = new Set(text.match(/[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*/gu));
  const matches = repos.filter((r) => names.has(r.name.toLowerCase()));
  if (matches.length > 1) return null;
  return matches[0] ?? primary;
}
