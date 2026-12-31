/**
 * With the automation of a project switched on, the whole project is worked off: every open card,
 * whatever its column and type, one after the other and without a step by a person.
 */
import {
  cardRepository,
  isFinalStatus,
  type Card,
  type ColumnRole,
  type Run,
} from '@runlane/shared';
import type { AutomationIntent } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import { moveCard } from '../board/cards.ts';
import { REPO_MOVED } from '../git/moved.ts';
import { followUps, originOf } from '../runs/follow-ups.ts';
import { sourceGuard } from './sources.ts';
import { putAside } from './handling.ts';
import { namedNumbers } from './pull-link.ts';
import { isParked } from '../runs/state.ts';
import { getPolicy, isOwner, setAside, standing } from './store.ts';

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

/** What an agent without files and shell says when it needs them (`actionRules`). */
const NEEDS_CODE = /\bTyp Code\b/i;
const NEEDS_TOOLS = /\b(?:Bash|Shell|Terminal|Git|Repo(?:sitory)?s?|Worktree)\b|werkzeug/i;

/** Whether an agent that may not change code found out that this card needs it. */
function needsCode(ctx: AppContext, card: Card): boolean {
  if (card.kind === 'code' || card.fields.runlane_read_only === true) return false;
  if (!ctx.repos.projectRepos.listByProject(card.project_id).length) return false;
  const last = ctx.repos.runs.listByCard(card.id).at(-1);
  if (!last || !isFinalStatus(last.status) || last.result?.completed !== false) return false;
  const missing = last.result.missing ?? '';
  if (card.kind === 'action' && NEEDS_CODE.test(missing)) return true;
  if (!standing(getPolicy(ctx, card.project_id))) return false;
  // Pull requests it names are merged for it; as code it would have to open one of its own.
  if (card.kind === 'action' && namedNumbers(card).size) return false;
  return NEEDS_CODE.test(missing) || NEEDS_TOOLS.test(missing);
}

/**
 * Whether the card is the owner's own work. Issues of strangers need a person who moves them, and
 * agents cannot feed the automation for ever: a chain of follow-up cards ends after a few links.
 */
function trusted(ctx: AppContext, card: Card): boolean {
  const events = ctx.repos.cardEvents.placements(card.id);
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

/**
 * What was left open before the owner last set the rules of the standing order gets one more try:
 * the agent may do more now.
 */
function mayDoMore(ctx: AppContext, card: Card, intent: AutomationIntent | undefined): boolean {
  const row = ctx.repos.automation.policies.get(card.project_id);
  if (!row || !standing(row.policy)) return false;
  if (intent?.state !== 'decision' || intent.reason !== 'open_points') return false;
  const last = ctx.repos.runs.listByCard(card.id).at(-1);
  if (!last || !isFinalStatus(last.status)) return false;
  return (
    last.created_at < row.activated_at || partsDone(ctx, card, last) || movedSince(ctx, card, last)
  );
}

/** The repository moved since: what could not be published then can be now. */
const movedSince = (ctx: AppContext, card: Card, last: Run) =>
  ctx.repos.cardEvents
    .listByCard(card.id)
    .some((e) => e.type === REPO_MOVED && e.created_at > last.created_at);

/** The parts the last run left to cards of their own are all done since: the rest can follow. */
function partsDone(ctx: AppContext, card: Card, last: Run): boolean {
  const parts = followUps(ctx, card.id).filter((part) => !part.archived);
  if (!parts.length || parts.some((part) => part.role !== 'done')) return false;
  // Both times are the server's; the clock of a runner may differ.
  return parts.some((part) => {
    const done = ctx.repos.cardEvents.placements(part.id).findLast((e) => e.type === 'moved');
    return !!done && done.created_at > last.created_at;
  });
}

const NAMED = /^[\s>*-]*(?:ziel-)?repo(?:sitory)?[\s*]*:[\s*`]*(?:[\w.-]+\/)?([\w.-]*\w)/im;

/** The repository a line such as "Repository: app" of the card names. */
function namedRepository(ctx: AppContext, card: Card) {
  const name = NAMED.exec(card.body)?.[1]?.toLowerCase();
  if (!name) return undefined;
  return ctx.repos.projectRepos
    .listByProject(card.project_id)
    .find((r) => r.name.toLowerCase() === name);
}

/** The card of an agent that says where it belongs, but was given another repository. */
function misplaced(ctx: AppContext, card: Card): boolean {
  const { repo_id } = card.agent_config;
  if (card.kind !== 'code' || card.pr || !repo_id || !originOf(ctx, card.id)) return false;
  // The rules of the project allow one repository only.
  if (getPolicy(ctx, card.project_id).repo_id) return false;
  const named = namedRepository(ctx, card);
  if (!named || named.id === repo_id) return false;
  const last = ctx.repos.runs.listByCard(card.id).at(-1);
  return !last || (isFinalStatus(last.status) && last.status !== 'succeeded');
}

/**
 * A project with several repositories: a code card without one gets the repository its labels or
 * its text name, otherwise the main one of the project.
 */
function repository(ctx: AppContext, card: Card, only: string | null) {
  if (card.kind !== 'code' && !needsCode(ctx, card)) return {};
  if (card.agent_config.repo_id && !misplaced(ctx, card)) return {};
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
    namedRepository(ctx, card) ??
    one((name) => labels.includes(name)) ??
    one((name) => words.has(name)) ??
    cardRepository({ ...card, kind: 'code' }, repos) ??
    // Several are named: the agent starts in the main one.
    (card.pr ? undefined : (repos.find((r) => r.primary) ?? repos[0]));
  return repo ? { agent_config: { ...card.agent_config, repo_id: repo.id } } : {};
}

/** Taking the card again helps only if there is a repository for it by now. */
const repositoryKnown = (ctx: AppContext, card: Card) =>
  !!repository(ctx, card, null).agent_config ||
  ctx.repos.projectRepos.listByProject(card.project_id).length === 1;

function wanted(
  ctx: AppContext,
  card: Card,
  role: ColumnRole,
  intent: AutomationIntent | undefined,
): boolean {
  if (needsCode(ctx, card) || mayDoMore(ctx, card, intent)) return true;
  if (misplaced(ctx, card)) return trusted(ctx, card);
  const lastRun = ctx.repos.runs.listByCard(card.id).at(-1);
  // Which repository is meant is decided here, also for a card that ran before without code.
  if (
    intent?.state === 'decision' &&
    intent.reason === 'repository' &&
    !intent.run_id &&
    !card.agent_config.repo_id
  )
    return repositoryKnown(ctx, card) && trusted(ctx, card);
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
  const placed = ctx.repos.cardEvents.placements(card.id).at(-1);
  return (
    !!placed &&
    byUser(placed.actor) &&
    (!lastRun || (isFinalStatus(lastRun.status) && lastRun.created_at < placed.created_at)) &&
    (intent?.since ?? '') < placed.created_at
  );
}

/** The standing order of a project that is in force, also while it is paused. */
function standingOrder(ctx: AppContext, projectId: string) {
  const row = ctx.repos.automation.policies.get(projectId);
  const policy = getPolicy(ctx, projectId);
  if (!row || !standing(policy)) return null;
  if (policy.valid_until && Date.parse(policy.valid_until) <= Date.now()) return null;
  if (ctx.repos.projects.get(projectId)?.archived !== false) return null;
  if (!isOwner(ctx, row.activated_by)) return null;
  return { policy, owner: row.activated_by };
}

/**
 * The cards the standing order takes by itself, in the order it does so. `only` sorts out cards
 * before the costly part.
 */
function* upcoming(
  ctx: AppContext,
  projectId: string,
  only: (id: string, role: ColumnRole, order: AutomationIntent | undefined) => boolean = () => true,
) {
  const orders = new Map(
    ctx.repos.automation.inProject(projectId).map((m) => [m.card_id, m.intent]),
  );
  const roles = new Map(
    ctx.repos.columns
      .listByProject(projectId)
      .filter((c) => OPEN[c.role] !== undefined)
      .map((c) => [c.id, c.role]),
  );
  if (!roles.size) return;
  const rank = (columnId: string) => OPEN[roles.get(columnId)!]!;
  // Cards the order itself moved to "ready" keep their turn behind those a person put there.
  const turn = (card: { id: string; column_id: string }) => {
    const moved = ctx.repos.cardEvents.placements(card.id).findLast((e) => e.type === 'moved');
    return moved?.payload.reason === 'pickup' ? OPEN.waiting! : rank(card.column_id);
  };
  const open = ctx.repos.cards
    .openIn(projectId, [...roles.keys()])
    .filter((card) => only(card.id, roles.get(card.column_id)!, orders.get(card.id)));
  const turns = new Map(open.map((card) => [card.id, turn(card)]));
  const candidates = open.sort(
    (a, b) =>
      turns.get(a.id)! - turns.get(b.id)! ||
      RANK[a.priority] - RANK[b.priority] ||
      (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0),
  );
  for (const { id, column_id } of candidates) {
    const card = ctx.repos.cards.get(id);
    if (!card || card.agent_config.profile === 'reviewer' || ctx.repos.plans.stepForCard(id))
      continue;
    const order = orders.get(id);
    if (order?.held) continue;
    if ((!order || order.state === 'observed') && putAside(ctx, id)) continue;
    const role = roles.get(column_id)!;
    if (wanted(ctx, card, role, order) && sourceGuard(ctx, card)) yield { card };
  }
}

/** The next card to commission in a project, or `null` if there is none or work is under way. */
export function nextPickup(ctx: AppContext, projectId: string) {
  const found = standingOrder(ctx, projectId);
  if (!found || found.policy.paused || ctx.repos.settings.getValue('automation_paused'))
    return null;
  // A card that runs, waits for its run or is about to get one takes a place.
  const taken = new Set<string>();
  for (const run of ctx.repos.runs.listByStatus(['queued', 'claimed', 'preparing', 'running'])) {
    const card = ctx.repos.cards.get(run.card_id);
    if (card?.project_id === projectId && !isParked(ctx, run) && !setAside(ctx, run))
      taken.add(card.id);
  }
  const elsewhere = ['dependency', 'scheduled', 'children', 'held'];
  for (const { card_id, intent } of ctx.repos.automation.inProject(projectId)) {
    // Put aside, it starts nothing; a run still at work was counted above.
    if (intent.held) continue;
    if (['queued', 'running'].includes(intent.state)) taken.add(card_id);
    // Checks of a pull request may take for ever; only a review by an agent occupies a runner.
    if (intent.state === 'review' && intent.reason === 'review_pending') taken.add(card_id);
    // A card that waits for another one or for its time must not keep the others waiting.
    if (intent.state === 'waiting' && !elsewhere.includes(intent.reason)) taken.add(card_id);
  }
  // As many at once as the project allows.
  const limit = ctx.repos.projects.get(projectId)!.defaults.max_parallel_runs ?? 1;
  if (taken.size > limit) return null;
  // With all places taken only a card that holds one itself can start.
  const free = (id: string) => taken.size < limit || taken.has(id);
  for (const { card } of upcoming(ctx, projectId, free)) {
    return {
      card,
      owner: found.owner,
      policy: found.policy,
      patch: {
        ...(needsCode(ctx, card) ? { kind: 'code' as const } : {}),
        ...repository(ctx, card, found.policy.repo_id),
        ...(card.body.trim() ? {} : { body: card.title }),
      },
    };
  }
  return null;
}

/** A card without an order, or one that was left open and may get another try. */
const waitsForTurn = (order: AutomationIntent | undefined) =>
  !order || (order.state === 'decision' && order.reason === 'open_points');

/** The cards that are taken (or taken again) as soon as there is a place, and what holds them. */
export function awaitingPickup(ctx: AppContext, projectId: string) {
  const cards = new Map<string, 'queued' | 'paused'>();
  const found = standingOrder(ctx, projectId);
  if (!found) return cards;
  const paused = found.policy.paused || !!ctx.repos.settings.getValue('automation_paused');
  for (const { card } of upcoming(ctx, projectId, (_id, _role, order) => waitsForTurn(order)))
    cards.set(card.id, paused ? 'paused' : 'queued');
  return cards;
}

/** A card that starts by itself does not stay among those that wait for the owner. */
export function returnToReady(ctx: AppContext, projectId: string) {
  const found = standingOrder(ctx, projectId);
  if (!found || found.policy.paused || ctx.repos.settings.getValue('automation_paused')) return;
  const columns = ctx.repos.columns.listByProject(projectId);
  const target = columns.find((c) => c.role === 'ready') ?? columns.find((c) => c.role === 'todo');
  if (!target || target.trigger?.on_enter === 'start_run') return;
  const stuck = (_id: string, role: ColumnRole, order: AutomationIntent | undefined) =>
    waitsForTurn(order) && (role === 'waiting' || role === 'blocked');
  for (const { card } of [...upcoming(ctx, projectId, stuck)])
    moveCard(ctx, card.id, { column_id: target.id }, 'system', 'pickup');
}
