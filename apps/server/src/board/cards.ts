import { scopeHash, isManaged, isOwner } from '../automation/store.ts';
import {
  adoptEdit,
  completeOrder,
  endArchived,
  handled,
  ownerMoved,
} from '../automation/handling.ts';
/**
 * Card service. Every change of a card goes through these functions, so that history
 * (`card_events`) and live updates stay complete; runs, scheduler and imports use them too.
 */
import { createRepositories, type Repositories } from '@runlane/db';
import type {
  Actor,
  Card,
  CardComment,
  CardCreate,
  CardMove,
  CardUpdate,
  CommentCreate,
  JsonRecord,
  Project,
} from '@runlane/shared';
import {
  cardRepository,
  isFinalStatus,
  cardCreateSchema,
  cardMoveSchema,
  commentCreateSchema,
} from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { checkSchedule } from '../schedule/cron.ts';
import { apiCard, findCard, sortFor, type ApiCard } from './common.ts';
import { addSystemComment } from './system-comments.ts';
import type { ExpectedCard, Position } from './schemas.ts';

/**
 * Why a card changed its column. Automation ignores `column_deleted`; a `bulk` move never starts a
 * run (`board/bulk.ts`).
 */
/** `pickup`: the standing order put a card back among those that start by themselves. */
export type MoveReason = 'move' | 'column_deleted' | 'bulk' | 'pickup';

function transaction<T>(ctx: AppContext, work: (repos: Repositories) => T): T {
  return ctx.db.transaction((tx) => work(createRepositories(tx)));
}

function publish(ctx: AppContext, type: string, project_id: string, data: unknown): void {
  ctx.events.publish({ type, project_id, data });
}

function columnOfProject(repos: Repositories, columnId: string, projectId: string) {
  const column = repos.columns.get(columnId);
  if (!column || column.project_id !== projectId) {
    throw new AppError(400, 'board.unknown_column', 'Diese Spalte gehört nicht zum Projekt.');
  }
  return column;
}

/** A card can only be given to a person who can see its project. */
function checkAssignee(repos: Repositories, projectId: string, assignee: string | null): void {
  if (!assignee?.startsWith('user:')) return;
  if (repos.access.hasProjectAccess(assignee.slice('user:'.length), projectId)) return;
  throw new AppError(
    400,
    'board.assignee_no_access',
    'Diese Person hat keinen Zugriff auf das Projekt.',
  );
}

/** Dependencies must be other cards of the same project and must not form a cycle. */
function checkDependencies(
  repos: Repositories,
  projectId: string,
  cardId: string | null,
  dependsOn: string[],
): string[] {
  const unique = [...new Set(dependsOn)];
  for (const id of unique) {
    const other = repos.cards.get(id);
    if (!other || other.project_id !== projectId || id === cardId) {
      throw new AppError(400, 'board.invalid_dependency', 'Ungültige Abhängigkeit.');
    }
  }
  const seen = new Set<string>();
  const queue = [...unique];
  while (cardId !== null && queue.length > 0) {
    const id = queue.pop()!;
    if (id === cardId) {
      throw new AppError(409, 'board.dependency_cycle', 'Die Karten würden aufeinander warten.');
    }
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(repos.cards.get(id)?.depends_on ?? []));
  }
  return unique;
}

export function createCard(
  ctx: AppContext,
  project: Project,
  input: CardCreate & Partial<Position>,
  actor: Actor,
  externalRef?: NonNullable<Card['external_ref']>,
): ApiCard {
  const card = transaction(ctx, (repos) => storeCard(repos, project, input, actor, externalRef));
  const result = apiCard(project, card);
  publish(ctx, 'card.created', project.id, { card: result, actor });
  return result;
}

/** Stores card and history in the caller's transaction; live publication follows the commit. */
export function storeCard(
  repos: Repositories,
  project: Project,
  input: CardCreate & Partial<Position>,
  actor: Actor,
  externalRef?: NonNullable<Card['external_ref']>,
): Card {
  const { after_id = null, before_id = null, ...rest } = input;
  const values = cardCreateSchema.parse(rest);
  if (
    values.agent_config.repo_id &&
    repos.projectRepos.get(values.agent_config.repo_id)?.project_id !== project.id
  )
    throw new AppError(400, 'board.unknown_repo', 'Repository gehört nicht zum Projekt.');
  if (values.schedule) checkSchedule(values.schedule);
  columnOfProject(repos, values.column_id, project.id);
  checkAssignee(repos, project.id, values.assignee);
  const depends_on = checkDependencies(repos, project.id, null, values.depends_on);
  const positioned = after_id !== null || before_id !== null;
  const sort = positioned
    ? sortFor(repos.cards.listByColumn(values.column_id), { after_id, before_id })
    : undefined;
  const created = repos.cards.create({
    ...values,
    ...(externalRef ? { external_ref: externalRef } : {}),
    depends_on,
    project_id: project.id,
    ...(sort === undefined ? {} : { sort }),
  });
  repos.cardEvents.create({
    card_id: created.id,
    type: 'created',
    actor,
    payload: { column_id: created.column_id },
  });
  return created;
}

/**
 * Moves a card within its project (PLAN 7). Publishes `card.moved` with
 * `{ card, from_column_id, to_column_id, actor, reason }`, also for a new position in the same
 * column (`from_column_id === to_column_id`). Column triggers hook in with `onCardEntered`.
 */
export function moveCard(
  ctx: AppContext,
  cardId: string,
  input: CardMove,
  actor: Actor,
  reason: MoveReason = 'move',
): ApiCard {
  const target = cardMoveSchema.parse(input);
  const { card, project } = findCard(ctx, cardId);
  if (card.archived) {
    throw new AppError(409, 'board.card_archived', 'Die Karte ist archiviert.');
  }
  // The owner's "done" ends the order of the card; nothing else may close it.
  const wanted = ctx.repos.columns.get(target.column_id);
  const order = ctx.repos.automation.byCard(card.id);
  if (
    wanted?.project_id === project.id &&
    wanted.role === 'done' &&
    wanted.id !== card.column_id &&
    order &&
    handled(order) &&
    isManaged(ctx, card.id) &&
    isOwner(ctx, actor)
  )
    completeOrder(ctx, card, actor, !!target.confirm, false);
  const moved = transaction(ctx, (repos) => {
    const to = columnOfProject(repos, target.column_id, project.id);
    if (to.role === 'done' && to.id !== card.column_id && isManaged(ctx, card.id)) {
      throw new AppError(409, 'automation.active', 'Der Abschluss dieses Auftrags wird geprüft.');
    }
    const siblings = repos.cards.listByColumn(to.id).filter((c) => c.id !== card.id);
    const updated = repos.cards.update(card.id, {
      column_id: to.id,
      sort: sortFor(siblings, target),
    })!;
    // Reordering inside a column is not worth a history entry.
    if (to.id !== card.column_id) {
      const from = repos.columns.get(card.column_id)!;
      repos.cardEvents.create({
        card_id: card.id,
        type: 'moved',
        actor,
        payload: {
          from_column_id: from.id,
          from_column_name: from.name,
          to_column_id: to.id,
          to_column_name: to.name,
          reason,
        },
      });
    }
    return updated;
  });
  const result = apiCard(project, moved);
  publish(ctx, 'card.moved', project.id, {
    card: result,
    from_column_id: card.column_id,
    to_column_id: moved.column_id,
    actor,
    reason,
  });
  if (moved.column_id !== card.column_id && (reason === 'move' || reason === 'bulk'))
    ownerMoved(ctx, moved, ctx.repos.columns.get(moved.column_id)!.role, actor);
  return result;
}

/** Equal as data: key order of stored JSON does not matter. */
function sameValue(a: unknown, b: unknown): boolean {
  const sorted = (value: unknown) =>
    JSON.stringify(value ?? null, (_key, entry: unknown) =>
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? Object.fromEntries(Object.entries(entry).sort(([x], [y]) => (x < y ? -1 : 1)))
        : entry,
    );
  return sorted(a) === sorted(b);
}

/**
 * Refuses a change whose base is outdated: a changed field must still hold the value the caller
 * read. Without that value only the version tells, so any change since then counts.
 */
function assertUnchanged(
  project: Project,
  current: Card,
  values: CardUpdate,
  expected: ExpectedCard,
): void {
  const outdated = expected.updated_at !== undefined && expected.updated_at !== current.updated_at;
  const fields = (Object.keys(values) as (keyof CardUpdate)[]).filter((key) => {
    if (sameValue(current[key], values[key])) return false;
    return expected[key] === undefined ? outdated : !sameValue(current[key], expected[key]);
  });
  if (fields.length)
    throw new AppError(409, 'board.card_changed', 'Die Karte wurde inzwischen geändert.', {
      fields,
      card: apiCard(project, current),
    });
}

/** The scheduler would make up for a one-off time that passed in the archive and start a run. */
const timePassed = ({ schedule }: Card) =>
  !!schedule && 'at' in schedule && Date.parse(schedule.at) <= Date.now();

const noteMissedTime = (ctx: AppContext, cardId: string) =>
  addSystemComment(ctx, cardId, 'card.missed_time');

/** The same for the cards of a project that comes back from the archive. */
export function dropMissedTimes(ctx: AppContext, projectId: string, actor: Actor): void {
  for (const card of ctx.repos.cards.listScheduled()) {
    if (card.project_id !== projectId || !timePassed(card)) continue;
    updateCard(ctx, card.id, { schedule: null }, actor);
    noteMissedTime(ctx, card.id);
  }
}

/** Changes fields of a card; `archived` archives or restores it. The column changes via `moveCard`. */
export function updateCard(
  ctx: AppContext,
  cardId: string,
  patch: CardUpdate,
  actor: Actor,
  source?: NonNullable<Card['external_ref']>,
  expected?: ExpectedCard,
): ApiCard {
  const { card, project } = findCard(ctx, cardId);
  const changed = Object.entries(patch).filter(
    ([key, value]) =>
      value !== undefined && JSON.stringify(value) !== JSON.stringify(card[key as keyof Card]),
  );
  const relink = source && JSON.stringify(card.external_ref) !== JSON.stringify(source);
  if (changed.length === 0 && !relink) return apiCard(project, card);

  const values = Object.fromEntries(changed) as CardUpdate;
  const missed = values.archived === false && patch.schedule === undefined && timePassed(card);
  if (missed) {
    values.schedule = null;
    changed.push(['schedule', null]);
  }
  const next = { ...card, ...values };
  if (
    values.agent_config?.repo_id &&
    ctx.repos.projectRepos.get(values.agent_config.repo_id)?.project_id !== project.id
  )
    throw new AppError(400, 'board.unknown_repo', 'Repository gehört nicht zum Projekt.');
  if (card.kind === 'code') {
    const repos = ctx.repos.projectRepos.listByProject(project.id);
    if (
      cardRepository(card, repos)?.id !== cardRepository(next, repos)?.id &&
      (card.pr?.state === 'open' ||
        ctx.repos.runs.listByCard(card.id).some((r) => !isFinalStatus(r.status)))
    )
      throw new AppError(
        409,
        'board.repo_in_use',
        'Repository ist durch einen Lauf oder offenen Pull Request belegt.',
      );
  }
  if (values.schedule) checkSchedule(values.schedule);
  const fields = changed.map(([key]) => key).filter((key) => key !== 'archived');
  if (relink) fields.push('external_ref');
  const updated = transaction(ctx, (repos) => {
    // Read and write in one transaction: nothing can slip in between check and change.
    if (expected) assertUnchanged(project, repos.cards.get(card.id)!, values, expected);
    if (values.assignee !== undefined) checkAssignee(repos, project.id, values.assignee);
    if (values.depends_on) {
      values.depends_on = checkDependencies(repos, project.id, card.id, values.depends_on);
    }
    // A restored card goes to the end of its column; its old position may be taken by now.
    const sort =
      values.archived === false
        ? sortFor(repos.cards.listByColumn(card.column_id), { after_id: null, before_id: null })
        : undefined;
    const row = repos.cards.update(card.id, {
      ...(values as Partial<Card>),
      ...(relink ? { external_ref: source } : {}),
      ...(sort === undefined ? {} : { sort }),
    })!;
    const event = (type: string, payload: JsonRecord = {}) =>
      repos.cardEvents.create({ card_id: card.id, type, actor, payload });
    const pending = repos.automation.byCard(card.id);
    // Filling the one explicitly missing field is allowed only for the owner
    // who commissioned this exact version. All other scope changes stay blocked.
    if (
      pending?.owner === actor &&
      pending.origin === 'user' &&
      !pending.intent.run_id &&
      !card.body.trim() &&
      row.body.trim() &&
      fields.length === 1 &&
      fields[0] === 'body' &&
      pending.scope_hash === scopeHash(ctx, card, project)
    ) {
      repos.automation.update(pending.id, {
        scope_hash: scopeHash(ctx, row, project),
        due: new Date().toISOString(),
      });
    }
    if (fields.length > 0) event('updated', { fields });
    if (values.archived !== undefined) event(values.archived ? 'archived' : 'restored');
    return row;
  });
  if (fields.length > 0) adoptEdit(ctx, card, updated, fields, actor);
  if (values.archived) endArchived(ctx, updated, actor);
  const result = apiCard(project, updated);
  publish(ctx, 'card.updated', project.id, { card: result, actor });
  if (missed) noteMissedTime(ctx, card.id);
  return result;
}

/** Publishes `card.commented` with `{ card_id, comment, actor }`; `actor` is also the author. */
export function addComment(
  ctx: AppContext,
  cardId: string,
  input: CommentCreate,
  actor: Actor,
): CardComment {
  const values = commentCreateSchema.parse(input);
  const { card, project } = findCard(ctx, cardId);
  const comment = ctx.repos.cardComments.create({ ...values, card_id: card.id, author: actor });
  publish(ctx, 'card.commented', project.id, { card_id: card.id, comment, actor });
  return comment;
}
