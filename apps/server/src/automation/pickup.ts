/**
 * With the automation of a project switched on, the whole project is worked off: every open card,
 * whatever its column and type, one after the other and without a step by a person.
 */
import { cardRepository, isFinalStatus, type Card, type ColumnRole } from '@runlane/shared';
import type { AutomationIntent } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import { originOf } from '../runs/follow-ups.ts';
import { sourceGuard } from './sources.ts';
import { handsFree } from './hands-free.ts';
import { putAside } from './handling.ts';
import { isParked } from '../runs/state.ts';
import { getPolicy, isOwner, standing } from './store.ts';

const RANK = { hoch: 0, mittel: 1, niedrig: 2 };
/** Open columns in the order they are worked off; what is running, in review or done is not open. */
const OPEN: Partial<Record<ColumnRole, number>> = {
  ready: 0,
  todo: 0,
  backlog: 1,
  custom: 1,
  waiting: 2,
  blocked: 2,
};

/** Whether an agent that may not change code found out that this card needs it (`actionRules`). */
function needsCode(ctx: AppContext, card: Card): boolean {
  if (card.kind !== 'action' || !ctx.repos.projectRepos.listByProject(card.project_id).length)
    return false;
  const last = ctx.repos.runs.listByCard(card.id).at(-1);
  return (
    !!last &&
    isFinalStatus(last.status) &&
    last.result?.completed === false &&
    /\bTyp Code\b/i.test(last.result.missing ?? '')
  );
}

/**
 * Whether the card is the owner's own work. Issues of strangers need a person who moves them, and
 * agents cannot feed the automation for ever: a chain of follow-up cards ends after a few links.
 */
function trusted(ctx: AppContext, card: Card): boolean {
  const events = ctx.repos.cardEvents.listByCard(card.id);
  if (events.some((e) => (e.type === 'created' || e.type === 'moved') && byUser(e.actor)))
    return true;
  const creator = events.find((e) => e.type === 'created')?.actor;
  if (creator?.startsWith('sync:')) return card.external_ref?.type === 'git-files';
  let origin = originOf(ctx, card.id);
  if (!origin) return false;
  for (let link = 1; origin && link < MAX_LINKS; link++) origin = originOf(ctx, origin.id);
  return !origin;
}
const MAX_LINKS = 4;
const byUser = (actor: string) => actor.startsWith('user:');

/** A card about pull requests that gave up before the owner let Runlane merge gets another try. */
function mayMergeNow(ctx: AppContext, card: Card, intent: AutomationIntent | undefined): boolean {
  const row = ctx.repos.automation.policies.get(card.project_id);
  if (!row || !handsFree(row.policy) || card.kind !== 'action') return false;
  const last = ctx.repos.runs.listByCard(card.id).at(-1);
  return (
    intent?.state === 'decision' &&
    intent.reason === 'open_points' &&
    !!last &&
    isFinalStatus(last.status) &&
    last.created_at < row.activated_at &&
    /\bPRs?\b|pull request/i.test(card.title + '\n' + card.body) &&
    /#\d|\/pull\/\d/.test(card.title + '\n' + card.body)
  );
}

/**
 * A project with several repositories: a code card without one gets the repository its labels or
 * its text name, otherwise the main one of the project.
 */
function repository(ctx: AppContext, card: Card, only: string | null) {
  if ((card.kind !== 'code' && !needsCode(ctx, card)) || card.agent_config.repo_id) return {};
  const repos = ctx.repos.projectRepos.listByProject(card.project_id);
  if (repos.length < 2) return {};
  const labels = card.labels.map((label) => label.toLowerCase());
  const words = new Set(
    (card.title + ' ' + card.body).toLowerCase().match(/[a-z0-9][a-z0-9._-]*[a-z0-9]/g),
  );
  const one = (test: (name: string) => boolean) => {
    const found = repos.filter((r) => test(r.name.toLowerCase()));
    return found.length === 1 ? found[0] : undefined;
  };
  const repo =
    repos.find((r) => r.id === only) ??
    one((name) => labels.includes(name)) ??
    one((name) => words.has(name)) ??
    cardRepository({ ...card, kind: 'code' }, repos) ??
    // Several are named: the agent starts in the main one.
    (card.pr ? undefined : (repos.find((r) => r.primary) ?? repos[0]));
  return repo ? { agent_config: { ...card.agent_config, repo_id: repo.id } } : {};
}

function wanted(
  ctx: AppContext,
  card: Card,
  role: ColumnRole,
  intent: AutomationIntent | undefined,
): boolean {
  if (needsCode(ctx, card) || mayMergeNow(ctx, card, intent)) return true;
  const lastRun = ctx.repos.runs.listByCard(card.id).at(-1);
  // Which repository is meant is decided here, also for a card that ran before without code.
  if (intent?.state === 'decision' && intent.reason === 'repository' && !card.agent_config.repo_id)
    return trusted(ctx, card);
  // New project rules void an order that never ran; the card is simply taken again.
  const open =
    !intent ||
    intent.state === 'observed' ||
    (intent.state === 'decision' && intent.reason === 'policy_changed');
  if (!lastRun && open) return trusted(ctx, card);
  // It failed before the automation knew the card: it gets one turn like all the others.
  if (!intent && lastRun && ['failed', 'timed_out'].includes(lastRun.status))
    return trusted(ctx, card);
  // A card that had its turn runs again only if a person puts it back into the ready column.
  if (role !== 'todo' && role !== 'ready') return false;
  const placed = ctx.repos.cardEvents
    .listByCard(card.id)
    .findLast((e) => e.type === 'created' || e.type === 'moved');
  return (
    !!placed &&
    byUser(placed.actor) &&
    (!lastRun || (isFinalStatus(lastRun.status) && lastRun.created_at < placed.created_at)) &&
    (intent?.since ?? '') < placed.created_at
  );
}

/** The next card to commission in a project, or `null` if there is none or work is under way. */
export function nextPickup(ctx: AppContext, projectId: string) {
  const row = ctx.repos.automation.policies.get(projectId);
  const p = getPolicy(ctx, projectId);
  if (!row || p.paused || !standing(p)) return null;
  if (p.valid_until && Date.parse(p.valid_until) <= Date.now()) return null;
  if (ctx.repos.settings.getValue('automation_paused')) return null;
  if (ctx.repos.projects.get(projectId)?.archived !== false) return null;
  if (!isOwner(ctx, row.activated_by)) return null;
  const orders = new Map(ctx.repos.automation.inProject(projectId).map((m) => [m.card_id, m]));
  // A card that runs, waits for its run or is about to get one takes a place.
  const taken = new Set<string>();
  for (const run of ctx.repos.runs.listByStatus(['queued', 'claimed', 'preparing', 'running'])) {
    const card = ctx.repos.cards.get(run.card_id);
    if (card?.project_id === projectId && !isParked(ctx, run)) taken.add(card.id);
  }
  const elsewhere = ['dependency', 'scheduled', 'children', 'held'];
  for (const { card_id, intent } of orders.values()) {
    if (['queued', 'running'].includes(intent.state)) taken.add(card_id);
    // Checks of a pull request may take for ever; only a review by an agent occupies a runner.
    if (intent.state === 'review' && intent.reason === 'review_pending') taken.add(card_id);
    // A card that waits for another one or for its time must not keep the others waiting.
    if (intent.state === 'waiting' && !elsewhere.includes(intent.reason)) taken.add(card_id);
  }
  // As many at once as the project allows.
  const limit = ctx.repos.projects.get(projectId)!.defaults.max_parallel_runs ?? 1;
  const roles = new Map(
    ctx.repos.columns
      .listByProject(projectId)
      .filter((c) => OPEN[c.role] !== undefined)
      .map((c) => [c.id, c.role]),
  );
  if (!roles.size) return null;
  const rank = (columnId: string) => OPEN[roles.get(columnId)!]!;
  const candidates = ctx.repos.cards
    .openIn(projectId, [...roles.keys()])
    .sort(
      (a, b) =>
        rank(a.column_id) - rank(b.column_id) ||
        RANK[a.priority] - RANK[b.priority] ||
        (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0),
    );
  for (const { id, column_id } of candidates) {
    const card = ctx.repos.cards.get(id);
    if (!card || card.agent_config.profile === 'reviewer' || ctx.repos.plans.stepForCard(id))
      continue;
    // The card itself does not count against its own start.
    if (taken.size - (taken.has(id) ? 1 : 0) >= limit) continue;
    const order = orders.get(id)?.intent;
    if ((!order || order.state === 'observed') && putAside(ctx, id)) continue;
    if (wanted(ctx, card, roles.get(column_id)!, orders.get(id)?.intent) && sourceGuard(ctx, card))
      return {
        card,
        owner: row.activated_by,
        policy: p,
        patch: {
          ...(needsCode(ctx, card) ? { kind: 'code' as const } : {}),
          ...repository(ctx, card, p.repo_id),
          ...(card.body.trim() ? {} : { body: card.title }),
        },
      };
  }
  return null;
}
