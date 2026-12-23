/**
 * Four-eyes principle (HS-12, opt-in per project via `defaults.four_eyes`): whoever started a run
 * may not approve its external actions or merge its result. The rule also binds the owner, except
 * when nobody else in the project could decide; that case is allowed and leaves an audit entry.
 */
import type { Project, Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { CONTINUED } from './store.ts';

const USER = 'user:';

/**
 * User ids that started this run or the runs it retries or reworks. A run that only continues
 * its parent after an answer or a decision was queued by the person who answered, not by a starter.
 */
export function startersOf(ctx: AppContext, run: Run): string[] {
  const events = ctx.repos.cardEvents
    .listByCard(run.card_id)
    .filter((event) => event.type === 'run_queued');
  const found = new Set<string>();
  const seen = new Set<string>();
  let current: Run | undefined = run;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const parent: Run | undefined = current.parent_run_id
      ? ctx.repos.runs.get(current.parent_run_id)
      : undefined;
    const continuation = !!parent && CONTINUED.includes(parent.exit_reason ?? '');
    if (!continuation) {
      const id = current.id;
      const queued = events.find((event) => event.payload?.run_id === id);
      if (queued?.actor.startsWith(USER)) found.add(queued.actor.slice(USER.length));
    }
    current = parent;
  }
  return [...found];
}

/** Whether somebody other than `excluded` may decide in this project (active owner, lead, reviewer). */
function hasPeer(ctx: AppContext, project: Project, excluded: string[]): boolean {
  return ctx.repos.users.list().some((user) => {
    if (user.deleted_at || excluded.includes(user.id)) return false;
    if (user.role === 'owner') return true;
    const role = ctx.repos.access.membership(user.id, project.id)?.role;
    return role === 'lead' || role === 'reviewer';
  });
}

export interface FourEyesState {
  starters: string[];
  /** The rule applies and `actor` is not allowed to decide. */
  blocked: boolean;
  /** The actor started the run, but nobody else could decide: allowed, to be audited. */
  selfApproved: boolean;
}

/** What the rule says about `actor` deciding on `run`. Tokens and other actors are never starters. */
export function fourEyesState(
  ctx: AppContext,
  project: Project,
  run: Run | undefined,
  actor: string,
): FourEyesState {
  const starters = run ? startersOf(ctx, run) : [];
  const none = { starters, blocked: false, selfApproved: false };
  if (!project.defaults.four_eyes || !actor.startsWith(USER)) return none;
  if (!starters.includes(actor.slice(USER.length))) return none;
  return hasPeer(ctx, project, starters)
    ? { starters, blocked: true, selfApproved: false }
    : { starters, blocked: false, selfApproved: true };
}

/** Throws `approvals.four_eyes_required` (403) if the rule forbids `actor` to decide. */
export function assertFourEyes(
  ctx: AppContext,
  project: Project,
  run: Run | undefined,
  actor: string,
): FourEyesState {
  const state = fourEyesState(ctx, project, run, actor);
  if (state.blocked) {
    throw new AppError(
      403,
      'approvals.four_eyes_required',
      'Vieraugenprinzip: Eine andere berechtigte Person muss freigeben, nicht die, die den Lauf gestartet hat.',
    );
  }
  return state;
}
