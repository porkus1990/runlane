/**
 * What the server remembers about a "new project" card once its repository exists. It is kept
 * apart from the card, whose fields users and agents can edit: only this decides which repository
 * may get a first commit on its default branch.
 */
import { z } from 'zod';
import { cardRepository, type Card, type ProjectRepo } from '@werkbank/shared';
import type { AppContext } from '../context.ts';

const stateSchema = z.object({
  project_id: z.string(),
  repo_id: z.string(),
  name: z.string(),
  path: z.string().nullable(),
  repo_url: z.string(),
  /** Created from a template repository: never empty, so never a first commit. */
  from_template: z.boolean(),
  /** The approved plan, as the human saw or changed it. */
  plan: z.string(),
  /** A run filled the repository and the board has its cards. */
  done: z.boolean(),
});
export type NewProjectState = z.infer<typeof stateSchema>;

const key = (cardId: string) => `new_project:${cardId}`;

export function readState(ctx: AppContext, cardId: string): NewProjectState | null {
  const row = ctx.repos.settings.list().find((s) => s.key === key(cardId));
  return row ? (stateSchema.safeParse(row.value).data ?? null) : null;
}

export function writeState(ctx: AppContext, cardId: string, state: NewProjectState): void {
  ctx.repos.settings.setValue(key(cardId), state);
}

export function newProjectPhase(ctx: AppContext, card: Card): 'plan' | 'code' | null {
  if (card.kind !== 'new_project') return null;
  return readState(ctx, card.id) ? 'code' : 'plan';
}

export function newProjectRepo(ctx: AppContext, cardId: string): ProjectRepo | null {
  const state = readState(ctx, cardId);
  return (state && ctx.repos.projectRepos.get(state.repo_id)) || null;
}

/** The repository a run of the card works on. */
export function runRepo(ctx: AppContext, card: Card): ProjectRepo | null {
  if (card.kind === 'new_project') return newProjectRepo(ctx, card.id);
  const repos = ctx.repos.projectRepos.listByProject(card.project_id);
  if (card.kind === 'code' && card.agent_config.repo_id) return cardRepository(card, repos);
  const ref = card.external_ref;
  if (ref?.provider === 'github' && ref.type === 'issue') {
    const name = ref.id.split('#')[0]?.toLowerCase();
    const linked = repos.find(
      (repo) =>
        repo.provider === 'github' &&
        !!repo.connection_id &&
        ctx.repos.connections.get(repo.connection_id)?.type === 'github_app' &&
        `${repo.owner}/${repo.name}`.toLowerCase() === name,
    );
    if (linked) return linked;
  }
  return cardRepository(card, repos);
}
