/**
 * A repository that was renamed or moved to another owner keeps answering under its old address,
 * but a search for its pull requests under the old owner finds nothing. The stored address follows
 * the host, so that nobody has to correct it by hand.
 */
import type { ProjectRepo } from '@runlane/shared';
import type { RepoInfo } from '@runlane/providers';
import type { AppContext } from '../context.ts';
import { scopeHash } from '../automation/store.ts';
import { atomically } from '../runs/transitions.ts';

/** Card event: a run of this card failed to publish while the address was outdated. */
export const REPO_MOVED = 'automation.repo_moved';

export function followMove(ctx: AppContext, repo: ProjectRepo, info: RepoInfo): boolean {
  const next = `${info.owner}/${info.name}`;
  const old = `${repo.owner}/${repo.name}`;
  if (next.toLowerCase() === old.toLowerCase()) return false;
  atomically(ctx, () => {
    const project = ctx.repos.projects.get(repo.project_id)!;
    const orders = ctx.repos.automation.inProject(project.id).flatMap((m) => {
      const card = ctx.repos.cards.get(m.card_id);
      return card ? [{ m, card, before: scopeHash(ctx, card, project) }] : [];
    });
    ctx.repos.projectRepos.update(repo.id, {
      owner: info.owner,
      name: info.name,
    });
    const from = `/${old}/pull/`.toLowerCase();
    for (const card of ctx.repos.cards.listByProject(project.id)) {
      const url = card.pr?.url;
      const at = url?.toLowerCase().indexOf(from) ?? -1;
      if (url && at >= 0)
        ctx.repos.cards.update(card.id, {
          pr: {
            ...card.pr!,
            url: `${url.slice(0, at)}/${next}/pull/${url.slice(at + from.length)}`,
          },
        });
      else if (
        !card.pr &&
        ctx.repos.runs.listByCard(card.id).some((r) => r.exit_reason === 'publish_failed')
      )
        ctx.repos.cardEvents.create({
          card_id: card.id,
          actor: 'system',
          type: REPO_MOVED,
          payload: { from: old, to: next },
        });
    }
    // The move changes nothing about what the owner ordered.
    for (const { m, card, before } of orders)
      if (m.scope_hash === before)
        ctx.repos.automation.update(m.id, {
          scope_hash: scopeHash(ctx, ctx.repos.cards.get(card.id)!, project),
        });
    ctx.repos.auditLog.create({
      action: 'git.repo_moved',
      actor: 'system',
      target: project.id,
      details: { from: old, to: next },
    });
  });
  return true;
}
