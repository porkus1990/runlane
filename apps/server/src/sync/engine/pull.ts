/**
 * Pull of one link (SY-3a): pages from the connector, mapping, cards created and changed only through the board
 * functions under the actor `sync:<link id>`, field-level comparison against the stored base hashes.
 * Push and conflict resolution are SY-3b.
 *
 * Rules: nothing starts by itself (trigger columns are avoided, the actor never
 * starts a run), no silent overwrite (both sides changed: conflict rule), no echo (the hashes of what the sync
 * wrote become the new base, so its own writes never count as local changes), external deletion archives.
 * Under `runlane_leads` (`leads.ts`) the source changes no existing card: it opens hints instead.
 */
import type { SyncBoardRow, SyncItemRow, SyncLinkRow, SyncSourceRow } from '@runlane/db';
import type { Card, Column, ExternalRef, Project, ServerEvent } from '@runlane/shared';
import {
  pullPageSchema,
  SyncError,
  type Connector,
  type ConnectorContext,
} from '@runlane/sync-sdk';
import type { ExternalItem } from '@runlane/sync-sdk';
import { addComment, createCard, moveCard, updateCard } from '../../board/cards.ts';
import { addSystemComment } from '../../board/system-comments.ts';
import type { AppContext } from '../../context.ts';
import { captureEvidence } from '../../automation/source-evidence.ts';
import { toSlug } from '../cockpit-upload.ts';
import { syncActorFor } from '../actor.ts';
import {
  decideLeads,
  DELETED_FIELD,
  GONE_MARK,
  oldMark,
  REREAD_MARK,
  REVIEW_URL,
  sentMark,
  statusMark,
  unsentMark,
} from './leads.ts';
import {
  defaultColumn,
  hashValue,
  localValue,
  mapFields,
  resolveStatusColumn,
  type Target,
  type TargetValue,
} from './mapping.ts';
import { hasOwnIdentity, originKey } from './origin.ts';
import { planItem } from './push.ts';

/** Guard against a connector that never ends. */
const MAX_PAGES = 10_000;
/** Overlap for `since`, so items changed while the last run was reading are seen again (unchanged ones are skipped). */
const SINCE_OVERLAP_MS = 5 * 60_000;
const MAX_COMMENT_BODY = 60_000;

export type PullCounts = Record<string, number>;

export interface PullEnv {
  ctx: AppContext;
  now: () => Date;
  signal: AbortSignal;
  /** Called after every page (lease renewal, progress). */
  heartbeat: () => void;
}

/** State of one pull, shared by its pages. */
interface PullState extends PullEnv {
  /** Identity of the board read from the connector, checked again per batch. */
  externalBoardId: string;
  /** The connector accepts changes (needed to know whether a local value will overwrite the source). */
  canPush: boolean;
  /** Cards of this project that came from this board, by external ID; read once, only if needed. */
  knownCards: () => Map<string, string>;
}

export interface PullResult {
  counts: PullCounts;
  truncated: boolean;
}

function bump(counts: PullCounts, key: string, by = 1): void {
  counts[key] = (counts[key] ?? 0) + by;
}

export async function pullLink(
  env: PullEnv,
  link: SyncLinkRow,
  source: SyncSourceRow,
  board: SyncBoardRow,
  connector: Connector,
  connectorContext: ConnectorContext,
): Promise<PullResult> {
  const { ctx } = env;
  const project = ctx.repos.projects.get(link.project_id);
  if (!project) throw new SyncError('permanent', 'Target project is gone.');
  const counts: PullCounts = {};
  let knownCards: Map<string, string> | undefined;
  const state: PullState = {
    ...env,
    externalBoardId: board.external_board_id,
    canPush: connector.push !== undefined && connector.describe().capabilities.includes('push'),
    knownCards: () =>
      (knownCards ??= cardsFromBoard(ctx, link, source.id, board.external_board_id)),
  };
  let truncated = false;
  let cursor = link.cursor;
  // Only a listing from the start that the connector calls complete tells what is gone.
  let whole = cursor === null;
  const listed = new Set<string>();
  const since = link.last_run_at
    ? new Date(Date.parse(link.last_run_at) - SINCE_OVERLAP_MS).toISOString()
    : null;
  const seenCursors = new Set<string>();

  for (let pageNo = 0; pageNo < MAX_PAGES; pageNo += 1) {
    if (env.signal.aborted) throw new SyncError('transient', 'Run was aborted.');
    const raw = await connector.pull(
      { boardId: board.external_board_id, cursor, since },
      connectorContext,
    );
    const parsed = pullPageSchema.safeParse(raw);
    if (!parsed.success)
      throw new SyncError('permanent', 'The connector returned an invalid page.');
    const page = parsed.data;
    if (page.truncated) truncated = true;
    if (page.skipped) bump(counts, 'skipped_invalid', page.skipped);
    // Entries without an ID cannot be known items; known ones that could not be read are named.
    whole &&= page.complete === true && !page.truncated;
    for (const item of page.items) listed.add(item.externalId);
    for (const id of page.unreadable ?? []) listed.add(id);
    await processPage(state, link, source, project, page.items, counts);
    env.heartbeat();
    cursor = page.nextCursor;
    // The cursor is stored per page: an interrupted run continues here instead of starting over.
    ctx.repos.syncLinks.update(link.id, { cursor });
    if (cursor === null) break;
    if (seenCursors.has(cursor))
      throw new SyncError('permanent', 'The connector repeated a cursor.');
    seenCursors.add(cursor);
  }
  if (whole) {
    const missing = missingItems(env, link, listed);
    await processPage(state, link, source, project, missing, counts);
  }
  if (truncated) bump(counts, 'truncated');
  return { counts, truncated };
}

/** Linked items a complete listing no longer names, as deletions. */
function missingItems(env: PullEnv, link: SyncLinkRow, listed: Set<string>): ExternalItem[] {
  return env.ctx.repos.syncItems
    .listByLink(link.id)
    .filter(
      (row) =>
        row.card_id !== null &&
        !listed.has(row.external_id) &&
        row.base_hashes[GONE_MARK] !== '1' &&
        row.base_hashes['x:archived'] !== '1',
    )
    .map((row) => ({
      externalId: row.external_id,
      version: row.external_version ?? 'gone',
      updatedAt: env.now().toISOString(),
      fields: {},
      deleted: true,
    }));
}

/** Items per transaction: one commit (one disk sync) per chunk instead of several per card, short blocks of the loop. */
export const PULL_CHUNK = 20;
/** More changed cards than this in one chunk are announced as one event (the board reloads) instead of one each. */
const EVENT_BUNDLE_OVER = 10;

/** Lets other work (requests, timers) run between two chunks. */
const yieldLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

async function processPage(
  env: PullState,
  link: SyncLinkRow,
  source: SyncSourceRow,
  project: Project,
  items: ExternalItem[],
  counts: PullCounts,
): Promise<void> {
  const { ctx } = env;
  // Columns are read once per page; they only change through a person, never through the sync.
  const columns = ctx.repos.columns.listByProject(project.id);
  for (let start = 0; start < items.length; start += PULL_CHUNK) {
    if (start > 0) await yieldLoop();
    processChunk(
      env,
      link,
      source,
      project,
      columns,
      items.slice(start, start + PULL_CHUNK),
      counts,
    );
  }
}

function processChunk(
  env: PullState,
  link: SyncLinkRow,
  source: SyncSourceRow,
  project: Project,
  columns: Column[],
  items: ExternalItem[],
  counts: PullCounts,
): void {
  const { ctx } = env;
  // Events of the chunk wait until it is committed (nothing is announced that a rollback takes back).
  const buffered: ServerEvent[] = [];
  const chunkCtx: AppContext = Object.create(ctx, {
    events: { value: { publish: (event: ServerEvent) => void buffered.push(event) } },
  });
  const chunkEnv: PullState = { ...env, ctx: chunkCtx };
  const known = new Map(
    ctx.repos.syncItems
      .listByExternalIds(
        link.id,
        items.map((i) => i.externalId),
      )
      .map((row) => [row.external_id, row]),
  );
  const hinted = new Set(ctx.repos.syncConflicts.listOpenByLink(link.id).map((c) => c.item_id));
  ctx.db.transaction(() => {
    // All items in this synchronous transaction come from the same board.
    // Never label data returned by an earlier board as a newly configured one.
    const board = ctx.repos.syncBoards.get(link.board_id);
    if (!board || board.source_id !== source.id || board.external_board_id !== env.externalBoardId)
      throw new SyncError('permanent', 'The board changed during the pull.');
    for (const item of items) {
      if (env.signal.aborted) throw new SyncError('transient', 'Run was aborted.');
      const eventOffset = buffered.length;
      try {
        // A savepoint per item: one broken item (e.g. a rejected card value) rolls back alone.
        ctx.db.transaction(() => {
          processItem(
            chunkEnv,
            link,
            source,
            project,
            columns,
            item,
            known.get(item.externalId),
            hinted,
            counts,
          );
          const existing = known.get(item.externalId);
          const isFile = source.connector === 'git-files';
          // Avoid per-card lookups for unchanged non-reference files. An existing
          // link still needs cleanup when its source field disappears.
          if (
            !item.deleted &&
            (isFile || source.connector === 'git-issues') &&
            (!existing ||
              existing.external_version !== item.version ||
              hinted.has(existing.id) ||
              (isFile && typeof item.fields['source'] === 'string'))
          ) {
            const row = ctx.repos.syncItems.findByExternal(link.id, item.externalId);
            const c = row?.card_id && ctx.repos.cards.get(row.card_id);
            if (
              c &&
              row.external_version === item.version &&
              c.external_ref?.['link_id'] === link.id &&
              !ctx.repos.syncConflicts.listByItem(row.id).some((x) => x.state === 'open')
            )
              captureEvidence(ctx, c, item.fields['source']);
          }
        });
      } catch (error) {
        buffered.length = eventOffset;
        if (error instanceof SyncError) throw error;
        bump(counts, 'item_errors');
        buffered.push({
          type: 'sync.item_failed',
          project_id: project.id,
          data: { link_id: link.id },
        });
      }
    }
  });
  const cardEvents = buffered.filter((e) => e.type.startsWith('card.'));
  if (cardEvents.length <= EVENT_BUNDLE_OVER) {
    for (const event of buffered) ctx.events.publish(event);
  } else {
    for (const event of buffered) if (!event.type.startsWith('card.')) ctx.events.publish(event);
    ctx.events.publish({
      type: 'card.bulk_changed',
      project_id: project.id,
      data: { count: cardEvents.length, link_id: link.id },
    });
  }
}

function processItem(
  env: PullState,
  link: SyncLinkRow,
  source: SyncSourceRow,
  project: Project,
  columns: Column[],
  item: ExternalItem,
  stored: SyncItemRow | undefined,
  /** Items of the link with an open conflict or hint. */
  hinted: Set<string>,
  counts: PullCounts,
): void {
  const { ctx } = env;
  const actor = syncActorFor(link.id);
  const leads = link.conflict_rule === 'runlane_leads';
  const mapped = mapFields(item.fields, link.mapping);
  for (const issue of mapped.issues) bump(counts, issue);

  if (item.deleted) {
    if (leads) hintDeleted(env, link, item, stored, actor, counts);
    else archiveDeleted(env, link, item, stored, actor, counts);
    return;
  }
  // An item that is back settles its `deleted` hint.
  let returned = stored?.base_hashes[GONE_MARK] === '1';
  let existing = returned ? markReturned(env, stored!) : stored;

  let card = existing?.card_id ? ctx.repos.cards.get(existing.card_id) : undefined;
  if (existing && card?.archived && archivedBySync(ctx, card.id)) {
    ({ card, item: existing } = revive(env, link, card, existing));
    returned = true;
  }
  const unseen = existing?.external_version !== item.version;
  if (existing?.card_id && !unseen && !returned) {
    // With open hints the item is looked at again: they close once both sides are equal.
    // A review changes without a new version of the item.
    const reviewed =
      item.review !== undefined ||
      Object.values(existing.base_hashes).some((v) => v.startsWith('waiting_review:'));
    if (
      !reviewed &&
      !(leads && (hinted.has(existing.id) || existing.base_hashes[REREAD_MARK] === item.version))
    ) {
      bump(counts, 'unchanged');
      return;
    }
  }
  if (!existing || !card) {
    createFromItem(env, link, source, project, columns, item, existing, mapped, counts);
    return;
  }
  if (card.archived) {
    // A person archived it (or an earlier deletion did): it is not brought back by the sync.
    if (leads) closeHints(env, existing.id);
    // Archiving is passed on even if the source changed since: the deletion needs its present version.
    if (
      link.mapping.propagate_delete &&
      link.direction === 'two_way' &&
      existing.base_hashes['x:archived'] !== '1'
    ) {
      ctx.repos.syncItems.upsert({
        link_id: link.id,
        external_id: item.externalId,
        external_version: item.version,
        now: env.now().toISOString(),
      });
    }
    bump(counts, 'skipped_archived');
    return;
  }
  if (leads && existing.base_hashes[REREAD_MARK] === item.version) {
    acknowledgeReread(env, link, source, columns, item, existing, card, mapped, counts);
    return;
  }
  updateFromItem(env, link, source, columns, item, existing, card, mapped, counts);
}

/**
 * Archived by the sync itself because the item was gone (the former rules), not by a person: neither by hand nor
 * by taking over a `deleted` hint.
 */
function archivedBySync(ctx: AppContext, cardId: string): boolean {
  const events = ctx.repos.cardEvents.listByCard(cardId);
  const at = events.findLastIndex((e) => e.type === 'archived');
  if (at < 0 || !events[at]!.actor.startsWith('sync:')) return false;
  return !events
    .slice(at)
    .some(
      (e) =>
        e.type === 'sync_conflict_resolved' &&
        e.payload['field'] === DELETED_FIELD &&
        e.payload['choice'] === 'external',
    );
}

/** The item is back: so is its card. */
function revive(
  env: PullState,
  link: SyncLinkRow,
  card: Card,
  item: SyncItemRow,
): { card: Card; item: SyncItemRow } {
  const { ctx } = env;
  updateCard(ctx, card.id, { archived: false }, syncActorFor(link.id));
  const hashes = { ...item.base_hashes };
  delete hashes['x:archived'];
  const { row } = ctx.repos.syncItems.upsert({
    link_id: item.link_id,
    external_id: item.external_id,
    base_hashes: hashes,
    now: env.now().toISOString(),
  });
  return { card: ctx.repos.cards.get(card.id)!, item: row };
}

/** Drops the mark of a vanished item and closes its hint. */
function markReturned(env: PullState, item: SyncItemRow): SyncItemRow {
  const { ctx } = env;
  const hashes = { ...item.base_hashes };
  delete hashes[GONE_MARK];
  for (const [key, mark] of Object.entries(hashes)) {
    if (key.startsWith(unsentMark('')) && mark.startsWith('gone:')) delete hashes[key];
  }
  for (const hint of ctx.repos.syncConflicts.listByItem(item.id)) {
    if (hint.state === 'open' && hint.field === DELETED_FIELD)
      ctx.repos.syncConflicts.resolve(hint.id, 'manual', env.now().toISOString());
  }
  return ctx.repos.syncItems.upsert({
    link_id: item.link_id,
    external_id: item.external_id,
    base_hashes: hashes,
    now: env.now().toISOString(),
  }).row;
}

function closeHints(env: PullState, itemId: string): void {
  for (const hint of env.ctx.repos.syncConflicts.listByItem(itemId)) {
    if (hint.state === 'open')
      env.ctx.repos.syncConflicts.resolve(hint.id, 'local', env.now().toISOString());
  }
}

/** The item disappeared in the source: the card stays, a person decides. Reported once per disappearance. */
function hintDeleted(
  env: PullState,
  link: SyncLinkRow,
  item: ExternalItem,
  existing: SyncItemRow | undefined,
  actor: string,
  counts: PullCounts,
): void {
  const { ctx } = env;
  const card = existing?.card_id ? ctx.repos.cards.get(existing.card_id) : undefined;
  if (!existing || !card || card.archived || existing.base_hashes[GONE_MARK] === '1') {
    if (existing && card?.archived) closeHints(env, existing.id);
    bump(counts, 'unchanged');
    return;
  }
  // Hints on single fields cannot be applied any more.
  closeHints(env, existing.id);
  ctx.repos.syncConflicts.open({
    link_id: link.id,
    item_id: existing.id,
    field: DELETED_FIELD,
    local_hash: hashValue(false),
    external_hash: hashValue(true),
    external_version: item.version,
  });
  ctx.repos.cardEvents.create({
    card_id: card.id,
    type: 'sync_conflict',
    actor,
    payload: { field: DELETED_FIELD, link_id: link.id },
  });
  ctx.repos.syncItems.upsert({
    link_id: link.id,
    external_id: item.externalId,
    base_hashes: { ...existing.base_hashes, [GONE_MARK]: '1' },
    now: env.now().toISOString(),
  });
  bump(counts, 'conflicts');
}

/** The item as our push left it: whatever it reads back is the new external base, never a hint. */
function acknowledgeReread(
  env: PullState,
  link: SyncLinkRow,
  source: SyncSourceRow,
  columns: Column[],
  item: ExternalItem,
  existing: SyncItemRow,
  card: Card,
  mapped: ReturnType<typeof mapFields>,
  counts: PullCounts,
): void {
  const hashes: Record<string, string> = { ...existing.base_hashes };
  for (const key of Object.keys(hashes)) {
    if (key === REREAD_MARK || key.startsWith(oldMark(''))) delete hashes[key];
  }
  noteReview(hashes, link, columns, item, card, mapped);
  for (const [target, value] of mapped.values) {
    const ext = externalOf(columns, link, target, value);
    if (ext !== undefined) hashes[`e:${target}`] = hashValue(ext);
    if (target === 'status' && typeof ext === 'string') hashes[statusMark(ext)] = value as string;
  }
  importComments(env, card.id, item, hashes, counts, source.connector);
  env.ctx.repos.syncItems.upsert({
    link_id: link.id,
    external_id: item.externalId,
    external_version: item.version,
    base_hashes: hashes,
    now: env.now().toISOString(),
  });
  bump(counts, 'unchanged');
}

/** A mapped value in local terms (status: the column ID), `undefined` if it has none. */
function externalOf(
  columns: Column[],
  link: SyncLinkRow,
  target: Target,
  value: TargetValue,
): TargetValue | undefined {
  if (target !== 'status') return value;
  return resolveStatusColumn(columns, link.mapping, value as string)?.column.id;
}

/**
 * Sent values that are not in the source yet: marked at the card while their review is open. Closed without being
 * merged, the source value counts as seen and nothing is sent again until the card changes.
 */
function noteReview(
  hashes: Record<string, string>,
  link: SyncLinkRow,
  columns: Column[],
  item: ExternalItem,
  card: Card,
  mapped: ReturnType<typeof mapFields>,
): void {
  for (const [key, sent] of Object.entries(hashes)) {
    if (!key.startsWith(sentMark(''))) continue;
    const target = key.slice(sentMark('').length) as Target;
    const value = mapped.values.get(target);
    const ext = value === undefined ? undefined : externalOf(columns, link, target, value);
    const arrived = ext !== undefined && hashValue(ext) === sent;
    if (arrived || !item.review) {
      delete hashes[key];
      if (hashes[unsentMark(target)]?.startsWith('waiting_review:'))
        delete hashes[unsentMark(target)];
      continue;
    }
    const open = item.review.state === 'open';
    const reason = open ? 'waiting_review' : 'review_rejected';
    hashes[unsentMark(target)] = `${reason}:${hashValue(localValue(card, target))}`;
    if (item.review.url) hashes[REVIEW_URL] = item.review.url;
    else delete hashes[REVIEW_URL];
    if (open) continue;
    delete hashes[key];
    delete hashes[oldMark(target)];
    if (ext !== undefined) hashes[`e:${target}`] = hashValue(ext);
  }
}

/**
 * Cards of the project that came from this board (external ID to card ID), also after the link was removed and
 * the board linked again. Of several cards with one ID an active one wins.
 */
export function cardsFromBoard(
  ctx: AppContext,
  link: SyncLinkRow,
  sourceId: string,
  externalBoardId: string,
): Map<string, string> {
  const found = new Map<string, string>();
  const source = ctx.repos.syncSources.get(sourceId);
  const refs = ctx.repos.cards.listSyncRefs(link.project_id, {
    link_id: link.id,
    source_id: sourceId,
    external_board_id: externalBoardId,
    key: source ? originKey(source, externalBoardId) : '',
    connector: source?.connector ?? '',
    loose: !!source && !hasOwnIdentity(source.connector),
  });
  // The former Cockpit import keyed its cards by board file name and card ID.
  if (source?.connector === 'git-files') {
    const file = externalBoardId.split('/').at(-1) ?? externalBoardId;
    refs.push(...ctx.repos.cards.listCockpitRefs(link.project_id, `${toSlug(file)}/`));
  }
  for (const ref of refs) {
    // A card another link still keeps up to date stays with it.
    if (ctx.repos.syncItems.listByCard(ref.id).some((item) => item.link_id !== link.id)) continue;
    if (!found.has(ref.external_id)) found.set(ref.external_id, ref.id);
  }
  return found;
}

function externalRef(
  link: SyncLinkRow,
  source: SyncSourceRow,
  externalBoardId: string | undefined,
  item: ExternalItem,
  url: string | null,
): ExternalRef {
  // Origin: source, board (link) and external ID together; two boards with equal IDs never collide.
  return {
    provider: 'sync',
    type: source.connector,
    id: item.externalId,
    ...(url ? { url } : {}),
    source_id: source.id,
    link_id: link.id,
    board_id: link.board_id,
    ...(externalBoardId
      ? {
          external_board_id: externalBoardId,
          origin: originKey(source, externalBoardId),
        }
      : {}),
  };
}

function createFromItem(
  env: PullState,
  link: SyncLinkRow,
  source: SyncSourceRow,
  project: Project,
  columns: Column[],
  item: ExternalItem,
  existing: SyncItemRow | undefined,
  mapped: ReturnType<typeof mapFields>,
  counts: PullCounts,
): void {
  const { ctx } = env;
  const actor = syncActorFor(link.id);

  const earlierId = env.knownCards().get(item.externalId);
  const earlier = earlierId ? ctx.repos.cards.get(earlierId) : undefined;
  if (!existing && earlier) {
    adoptCard(env, link, source, columns, item, earlier, mapped, counts);
    return;
  }

  const status = mapped.values.get('status');
  let column: Column | null = null;
  if (typeof status === 'string') {
    const choice = resolveStatusColumn(columns, link.mapping, status);
    if (choice) {
      column = choice.column;
      if (choice.trigger === 'replaced') bump(counts, 'trigger_replaced');
      if (choice.trigger === 'allowed') bump(counts, 'trigger_allowed');
    } else bump(counts, 'unmapped_status');
  }
  column ??= defaultColumn(columns);
  if (!column) {
    bump(counts, 'skipped_no_column');
    return;
  }

  // The card, origin and sync row commit together in the item's savepoint.
  // Write the complete row once and still repair older, incomplete imports.
  const orphan = existing && earlier?.external_ref?.['link_id'] === link.id ? earlier : undefined;
  const title =
    typeof mapped.values.get('title') === 'string'
      ? (mapped.values.get('title') as string)
      : item.externalId.slice(0, 300);
  const body =
    typeof mapped.values.get('text') === 'string' ? (mapped.values.get('text') as string) : '';
  const priority = mapped.values.get('priority');
  const labels = mapped.values.get('labels');
  const type = mapped.values.get('type');
  const custom: Record<string, TargetValue> = {};
  for (const [target, value] of mapped.values) {
    if (target.startsWith('custom:')) custom[target.slice('custom:'.length)] = value;
  }

  let created: Card;
  if (orphan) {
    created = orphan;
    bump(counts, 'repaired');
  } else {
    created = createCard(
      ctx,
      project,
      {
        column_id: column.id,
        title,
        body,
        ...(typeof priority === 'string' ? { priority: priority as Card['priority'] } : {}),
        ...(Array.isArray(labels) ? { labels: labels as string[] } : {}),
        ...(typeof type === 'string' ? { kind: type as Card['kind'] } : {}),
        fields: custom as Card['fields'],
      },
      actor,
      externalRef(link, source, env.externalBoardId, item, mapped.url),
    );
    ctx.repos.cardEvents.create({
      card_id: created.id,
      type: 'sync_imported',
      actor,
      payload: { source_id: source.id, link_id: link.id },
    });
    bump(counts, 'created');
  }

  const hashes: Record<string, string> = { ...existing?.base_hashes };
  const statusValue: TargetValue = created.column_id;
  for (const [target, value] of mapped.values) {
    const ext = target === 'status' ? statusValue : value;
    const local = localValue(created, target);
    // Both sides start from what the card holds now (a rejected or clamped value is not "changed").
    hashes[`e:${target}`] = hashValue(ext);
    hashes[`l:${target}`] = hashValue(local);
    if (target === 'status' && typeof status === 'string')
      hashes[statusMark(created.column_id)] = status;
  }
  importComments(env, created.id, item, hashes, counts, source.connector);
  ctx.repos.syncItems.upsert({
    link_id: link.id,
    external_id: item.externalId,
    card_id: created.id,
    external_version: item.version,
    local_version: item.comments?.length
      ? ctx.repos.cards.get(created.id)!.updated_at
      : created.updated_at,
    base_hashes: hashes,
    now: env.now().toISOString(),
  });
}

/**
 * A card that already came from this board is linked again instead of creating a second one. It stays as it is:
 * an archived one stays away, for an active one the link's rule decides about differences.
 */
function adoptCard(
  env: PullState,
  link: SyncLinkRow,
  source: SyncSourceRow,
  columns: Column[],
  item: ExternalItem,
  card: Card,
  mapped: ReturnType<typeof mapFields>,
  counts: PullCounts,
): void {
  const { ctx } = env;
  const hashes: Record<string, string> = {};
  // Comments the card may already hold are not imported a second time.
  for (const comment of item.comments ?? []) hashes[`c:${comment.externalId}`] = '1';
  // Archived before: that is never passed on to the source as a deletion.
  const back = card.archived && archivedBySync(ctx, card.id);
  if (card.archived && !back) hashes['x:archived'] = '1';
  const imported =
    card.external_ref?.provider === 'cockpit'
      ? card.external_ref.id
      : card.external_ref?.['cockpit'];
  let linked = ctx.repos.cards.update(card.id, {
    external_ref: {
      ...externalRef(link, source, env.externalBoardId, item, mapped.url),
      // The former import still recognises its card.
      ...(typeof imported === 'string' ? { cockpit: imported } : {}),
    },
  })!;
  const row = ctx.repos.syncItems.upsert({
    link_id: link.id,
    external_id: item.externalId,
    card_id: card.id,
    external_version: card.archived && !back ? item.version : null,
    base_hashes: hashes,
    now: env.now().toISOString(),
  }).row;
  if (back) {
    updateCard(ctx, card.id, { archived: false }, syncActorFor(link.id));
    linked = ctx.repos.cards.get(card.id)!;
  } else if (card.archived) {
    bump(counts, 'skipped_archived');
    return;
  }
  bump(counts, 'adopted');
  updateFromItem(env, link, source, columns, item, row, linked, mapped, counts);
}

function updateFromItem(
  env: PullState,
  link: SyncLinkRow,
  source: SyncSourceRow,
  columns: Column[],
  item: ExternalItem,
  existing: SyncItemRow,
  card: Card,
  mapped: ReturnType<typeof mapFields>,
  counts: PullCounts,
): void {
  const { ctx } = env;
  const actor = syncActorFor(link.id);
  const hashes: Record<string, string> = { ...existing.base_hashes };
  const openConflicts = ctx.repos.syncConflicts
    .listByItem(existing.id)
    .filter((c) => c.state === 'open');
  const apply: { target: Target; value: TargetValue; extHash: string }[] = [];
  let conflicts = 0;
  const leads = link.conflict_rule === 'runlane_leads';
  // Source values from before our push that it still shows, and real changes next to them.
  let pending = 0;
  let changed = 0;
  const delivery = ctx.repos.syncOutbox.findByItem(existing.id);
  const planEnv = { columns, canDelete: false, statusMemo: new Map<string, string | null>() };
  const willSend = (target: Target) =>
    link.direction === 'two_way' &&
    env.canPush &&
    delivery?.state !== 'rejected' &&
    delivery?.state !== 'dead' &&
    planItem(planEnv, link, { ...existing, external_version: item.version }, card, {}, target) !==
      null;

  noteReview(hashes, link, columns, item, card, mapped);

  for (const [target, value] of mapped.values) {
    let ext: TargetValue = value;
    if (target === 'status') {
      const choice = resolveStatusColumn(columns, link.mapping, value as string);
      if (!choice) {
        bump(counts, 'unmapped_status');
        continue;
      }
      if (choice.trigger === 'replaced') bump(counts, 'trigger_replaced');
      if (choice.trigger === 'allowed') bump(counts, 'trigger_allowed');
      ext = choice.column.id;
      hashes[statusMark(choice.column.id)] = value as string;
    }
    const extHash = hashValue(ext);
    const locHash = hashValue(localValue(card, target));
    const baseExt = hashes[`e:${target}`];
    const baseLoc = hashes[`l:${target}`];
    const openConflict = openConflicts.find((c) => c.field === target);
    const settle = (resolution: 'external' | 'local' | 'manual') => {
      if (openConflict)
        ctx.repos.syncConflicts.resolve(openConflict.id, resolution, env.now().toISOString());
    };
    const report = () => {
      const { created } = ctx.repos.syncConflicts.open({
        link_id: link.id,
        item_id: existing.id,
        field: target,
        local_hash: locHash,
        external_hash: extHash,
        external_version: item.version,
      });
      if (!created) return;
      conflicts += 1;
      ctx.repos.cardEvents.create({
        card_id: card.id,
        type: 'sync_conflict',
        actor,
        payload: { field: target, link_id: link.id },
      });
    };

    if (leads) {
      const verdict = decideLeads({
        target,
        ext: extHash,
        loc: locHash,
        baseExt,
        baseLoc,
        before: hashes[oldMark(target)],
        willSend: () => willSend(target),
      });
      if (verdict === 'pending') {
        pending += 1;
        continue;
      }
      delete hashes[oldMark(target)];
      if (verdict === 'known') continue;
      if (verdict === 'baseline') {
        hashes[`e:${target}`] = extHash;
        continue;
      }
      if (extHash !== baseExt) changed += 1;
      hashes[`e:${target}`] = extHash;
      if (verdict === 'same') {
        hashes[`l:${target}`] = locHash;
        settle('manual');
      } else if (verdict === 'take') {
        apply.push({ target, value: ext, extHash });
        settle('external');
      } else if (verdict === 'hint') {
        // Without a base a later local edit could not be told apart from this state.
        hashes[`l:${target}`] ??= locHash;
        report();
      } else {
        if (verdict === 'send') {
          bump(counts, 'local_kept');
          const replaced = columns.find((c) => c.id === ext)?.name;
          if (replaced) {
            addSystemComment(ctx, card.id, 'sync.status_replaced', { status: replaced });
          }
        }
        settle('local');
      }
      continue;
    }

    if (extHash === baseExt && !openConflict) continue; // the external side did not change this field
    const localChanged = baseLoc === undefined ? locHash !== extHash : locHash !== baseLoc;
    let take = false;
    if (extHash === locHash) {
      hashes[`e:${target}`] = extHash;
      hashes[`l:${target}`] = locHash;
      if (openConflict)
        ctx.repos.syncConflicts.resolve(openConflict.id, 'manual', env.now().toISOString());
      continue;
    }
    if (!localChanged) take = true;
    else {
      switch (link.conflict_rule) {
        case 'external_wins':
          take = true;
          break;
        case 'local_wins':
          // The external value is acknowledged, the local one stays (and is pushed later, SY-3b).
          hashes[`e:${target}`] = extHash;
          bump(counts, 'local_kept');
          if (openConflict)
            ctx.repos.syncConflicts.resolve(openConflict.id, 'local', env.now().toISOString());
          continue;
        case 'latest_wins':
          take = Date.parse(item.updatedAt) >= Date.parse(card.updated_at);
          if (!take) {
            hashes[`e:${target}`] = extHash;
            bump(counts, 'local_kept');
          }
          break;
        case 'manual':
        case 'runlane_leads':
          report();
          continue;
      }
    }
    if (take) {
      apply.push({ target, value: ext, extHash });
      if (openConflict)
        ctx.repos.syncConflicts.resolve(openConflict.id, 'external', env.now().toISOString());
    }
  }

  let latest = card;
  const patch: Record<string, unknown> = {};
  let columnId: string | null = null;
  const custom: Record<string, unknown> = { ...card.fields };
  let customChanged = false;
  for (const { target, value } of apply) {
    switch (target) {
      case 'title':
        patch['title'] = value;
        break;
      case 'text':
        patch['body'] = value;
        break;
      case 'priority':
        patch['priority'] = value;
        break;
      case 'labels':
        patch['labels'] = value;
        break;
      case 'type':
        patch['kind'] = value;
        break;
      case 'status':
        columnId = value as string;
        break;
      default:
        custom[target.slice('custom:'.length)] = value;
        customChanged = true;
    }
  }
  if (customChanged) patch['fields'] = custom;
  if (Object.keys(patch).length > 0) {
    latest = updateCard(ctx, card.id, patch, actor);
  }
  if (columnId !== null && columnId !== card.column_id) {
    latest = moveCard(ctx, card.id, { column_id: columnId }, actor);
  }
  for (const { target, extHash } of apply) {
    hashes[`e:${target}`] = extHash;
    // What the card holds after the write is the local base: this is what keeps the sync's own write out of
    // later "local change" checks (no echo).
    hashes[`l:${target}`] = hashValue(localValue(latest, target));
  }

  importComments(env, card.id, item, hashes, counts, source.connector);
  if (!leads) delete hashes[REREAD_MARK];
  if (apply.length > 0) bump(counts, 'updated');
  else if (conflicts === 0) bump(counts, 'unchanged');
  if (conflicts > 0) bump(counts, 'conflicts', conflicts);

  // With an open conflict the version is not stored as seen, so the next run looks at the item again. Under
  // `runlane_leads` a hint is remembered by its hashes; only a source that has not caught up with our push keeps
  // the pushed version.
  const stillOpen = leads
    ? pending > 0 && changed === 0
    : ctx.repos.syncConflicts.listByItem(existing.id).some((c) => c.state === 'open');
  ctx.repos.syncItems.upsert({
    link_id: link.id,
    external_id: item.externalId,
    card_id: card.id,
    external_version: stillOpen ? (existing.external_version ?? null) : item.version,
    local_version: ctx.repos.cards.get(card.id)!.updated_at,
    base_hashes: hashes,
    now: env.now().toISOString(),
  });
}

function archiveDeleted(
  env: PullEnv,
  link: SyncLinkRow,
  item: ExternalItem,
  existing: SyncItemRow | undefined,
  actor: string,
  counts: PullCounts,
): void {
  const { ctx } = env;
  const card = existing?.card_id ? ctx.repos.cards.get(existing.card_id) : undefined;
  if (!existing || !card) {
    bump(counts, 'unchanged');
    return;
  }
  if (!card.archived) {
    // Never deleted: the card is archived and the history says why.
    updateCard(ctx, card.id, { archived: true }, actor);
    ctx.repos.cardEvents.create({
      card_id: card.id,
      type: 'sync_deleted',
      actor,
      payload: { link_id: link.id },
    });
    bump(counts, 'archived');
  } else bump(counts, 'unchanged');
  ctx.repos.syncItems.upsert({
    link_id: link.id,
    external_id: item.externalId,
    card_id: card.id,
    external_version: item.version,
    // Marks "archived because the external item is gone": that is not a local deletion to pass on (SY-3b).
    base_hashes: { ...existing.base_hashes, 'x:archived': '1' },
    now: env.now().toISOString(),
  });
}

/** External comments as `system` comments with a visible "foreign text" header; each one only once. */
function importComments(
  env: PullEnv,
  cardId: string,
  item: ExternalItem,
  hashes: Record<string, string>,
  counts: PullCounts,
  origin: string,
): void {
  for (const comment of item.comments ?? []) {
    const key = `c:${comment.externalId}`;
    if (hashes[key] !== undefined) continue;
    const author = (comment.author ?? 'unknown').replace(/[\r\n`*_]/g, ' ').slice(0, 100);
    const body = `**${author} (external, ${origin}):**\n\n${comment.body}`.slice(
      0,
      MAX_COMMENT_BODY,
    );
    addComment(env.ctx, cardId, { body, kind: 'comment' }, 'system');
    hashes[key] = '1';
    bump(counts, 'comments');
  }
}
