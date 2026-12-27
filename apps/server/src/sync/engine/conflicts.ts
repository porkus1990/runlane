/**
 * Settling an open conflict (SY-3b). Both current values are read again (the card, and the external item through a
 * pull of the board: the contract has no single-item call), the chosen side is written to the other, the base
 * values are updated and the conflict is closed. The audit entry is written by the route, not here.
 * The building blocks are shared with the card hints (`hints.ts`).
 */
import type {
  SyncBoardRow,
  SyncConflictRow,
  SyncItemRow,
  SyncLinkRow,
  SyncSourceRow,
} from '@runlane/db';
import {
  pullPageSchema,
  type Connector,
  type ConnectorContext,
  type ExternalItem,
} from '@runlane/sync-sdk';
import type { Card, Column, SyncMapping } from '@runlane/shared';
import { holdBack } from '../../board/bulk.ts';
import { moveCard, updateCard } from '../../board/cards.ts';
import { addSystemComment } from '../../board/system-comments.ts';
import type { AppContext } from '../../context.ts';
import { AppError } from '../../errors.ts';
import { runService } from '../../runs/service.ts';
import { TRIGGER_JOB } from '../../runs/triggers.ts';
import { syncActorFor } from '../actor.ts';
import { DELETED_FIELD } from './leads.ts';
import {
  hashValue,
  localValue,
  mapFields,
  resolveStatusColumn,
  type Target,
  type TargetValue,
} from './mapping.ts';
import { planItem, recordApplied, type PushCounts } from './push.ts';

const MAX_PAGES = 1000;

export const cannotResolve = () =>
  new AppError(
    409,
    'sync.cannot_resolve',
    'Der Konflikt lässt sich gerade nicht lösen (Karte archiviert oder Element extern nicht mehr lesbar).',
  );

export const staleHint = () =>
  new AppError(
    409,
    'sync.hint_stale',
    'Die Karte wurde seit der Anzeige geändert. Bitte den Hinweis neu laden.',
  );

/** The external item, found by paging through the board; `null` if it is not (or no longer) there. */
export async function fetchExternalItem(
  connector: Connector,
  boardId: string,
  externalId: string,
  connectorContext: ConnectorContext,
  signal: AbortSignal,
): Promise<ExternalItem | null> {
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES && !signal.aborted; page += 1) {
    const parsed = pullPageSchema.safeParse(
      await connector.pull({ boardId, cursor, since: null }, connectorContext),
    );
    if (!parsed.success) return null;
    const found = parsed.data.items.find((i) => i.externalId === externalId);
    if (found) return found.deleted ? null : found;
    cursor = parsed.data.nextCursor;
    if (cursor === null) return null;
  }
  return null;
}

export interface ResolveEnv {
  ctx: AppContext;
  now: () => Date;
  signal: AbortSignal;
}

/** External value of a target in local terms (status: the column ID), `undefined` if there is none. */
export function externalValue(
  columns: Column[],
  mapping: SyncMapping,
  external: ExternalItem,
  target: Target,
): TargetValue | undefined {
  const value = mapFields(external.fields, mapping).values.get(target);
  if (target !== 'status' || typeof value !== 'string') return value;
  return resolveStatusColumn(columns, mapping, value)?.column.id;
}

/** Writes external values onto a card as the sync: all fields at once, then the column. Starts nothing. */
export function writeValues(
  ctx: AppContext,
  card: Card,
  values: Map<Target, TargetValue>,
  actor: string,
): Card {
  const patch: Record<string, unknown> = {};
  const custom: Record<string, unknown> = { ...card.fields };
  let columnId: string | null = null;
  for (const [target, value] of values) {
    switch (target) {
      case 'status':
        columnId = value as string;
        break;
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
      default:
        custom[target.slice('custom:'.length)] = value;
        patch['fields'] = custom;
    }
  }
  let latest = card;
  if (Object.keys(patch).length > 0) {
    // Before the write: no start that is still waiting may pick up a foreign title or text.
    if ('title' in patch || 'body' in patch) withdrawStart(ctx, card.id);
    latest = updateCard(ctx, card.id, patch, actor);
  }
  if (columnId !== null && columnId !== latest.column_id) {
    // Like a bulk change: cards waiting for this one are not started.
    latest = moveCard(ctx, card.id, { column_id: columnId }, actor, 'bulk');
    if (ctx.repos.columns.get(columnId)?.role === 'done') {
      holdBack(ctx, new Set([card.id]), 'sync.held');
    }
  }
  return latest;
}

function withdrawStart(ctx: AppContext, cardId: string): void {
  let withdrawn = false;
  for (const job of ctx.repos.jobs.listByType(TRIGGER_JOB)) {
    if (job.payload['card_id'] !== cardId) continue;
    ctx.repos.jobs.delete(job.id);
    withdrawn = true;
  }
  const run = runService(ctx).openRun(cardId);
  if (run?.status === 'queued') {
    runService(ctx).cancel(run.id, 'system');
    withdrawn = true;
  }
  if (withdrawn) addSystemComment(ctx, cardId, 'sync.start_withdrawn');
}

/** Takes over a disappearance: the card is archived (never deleted) and nothing is sent back. */
export function archiveGone(
  ctx: AppContext,
  linkId: string,
  item: SyncItemRow,
  card: Card,
  now: string,
): void {
  const actor = syncActorFor(linkId);
  if (!card.archived) {
    updateCard(ctx, card.id, { archived: true }, actor);
    ctx.repos.cardEvents.create({
      card_id: card.id,
      type: 'sync_deleted',
      actor,
      payload: { link_id: linkId },
    });
  }
  const stored = ctx.repos.syncItems.get(item.id) ?? item;
  ctx.repos.syncItems.upsert({
    link_id: linkId,
    external_id: item.external_id,
    base_hashes: { ...stored.base_hashes, 'x:archived': '1' },
    now,
  });
}

export async function resolveConflictNow(
  env: ResolveEnv,
  link: SyncLinkRow,
  source: SyncSourceRow,
  board: SyncBoardRow,
  connector: Connector,
  connectorContext: ConnectorContext,
  conflict: SyncConflictRow,
  item: SyncItemRow,
  choice: 'external' | 'local',
  actor: string,
): Promise<void> {
  const { ctx } = env;
  const card = item.card_id ? ctx.repos.cards.get(item.card_id) : undefined;
  if (conflict.field === DELETED_FIELD) {
    if (!card) throw cannotResolve();
    const now = env.now().toISOString();
    if (choice === 'external') archiveGone(ctx, link.id, item, card, now);
    ctx.repos.syncConflicts.resolve(conflict.id, choice, now);
    ctx.repos.cardEvents.create({
      card_id: card.id,
      type: 'sync_conflict_resolved',
      actor,
      payload: { field: conflict.field, choice, link_id: link.id, source_id: source.id },
    });
    return;
  }
  if (!card || card.archived) throw cannotResolve();
  const shown = hashValue(localValue(card, conflict.field as Target));
  const external = await fetchExternalItem(
    connector,
    board.external_board_id,
    item.external_id,
    connectorContext,
    env.signal,
  );
  if (!external) throw cannotResolve();

  const field = conflict.field as Target;
  const columns = ctx.repos.columns.listByProject(link.project_id);
  const extValue = externalValue(columns, link.mapping, external, field);
  if (extValue === undefined) throw cannotResolve();

  const now = env.now().toISOString();
  const syncActor = syncActorFor(link.id);
  const extHash = hashValue(extValue);
  let pushed = false;
  let localHash: string | null = null;

  if (choice === 'external') {
    // Edited while the source was read: nothing is overwritten.
    const fresh = ctx.repos.cards.get(card.id)!;
    if (hashValue(localValue(fresh, field)) !== shown) throw staleHint();
    const latest = writeValues(ctx, fresh, new Map([[field, extValue]]), syncActor);
    localHash = hashValue(localValue(latest, field));
  } else {
    // The external value counts as seen; the local one is sent if the link and the field allow it.
    const planned = planItem(
      { columns, canDelete: false, statusMemo: new Map() },
      link,
      { ...item, external_version: external.version },
      card,
      {} as PushCounts,
      field,
    );
    const canPush =
      link.direction === 'two_way' &&
      connector.push !== undefined &&
      connector.describe().capabilities.includes('push');
    if (planned && canPush) {
      const [outcome] = await connector.push!(
        { boardId: board.external_board_id, changes: [planned.change] },
        connectorContext,
      );
      if (!outcome || outcome.status !== 'applied') throw cannotResolve();
      recordApplied(ctx, planned, outcome, now);
      pushed = true;
    }
  }

  const others = ctx.repos.syncConflicts
    .listByItem(item.id)
    .some((c) => c.state === 'open' && c.id !== conflict.id);
  const stored = ctx.repos.syncItems.get(item.id) ?? item;
  const hashes = { ...stored.base_hashes, [`e:${field}`]: extHash };
  if (localHash !== null) hashes[`l:${field}`] = localHash;
  ctx.repos.syncItems.upsert({
    link_id: link.id,
    external_id: item.external_id,
    card_id: card.id,
    // With another open conflict on the item the new version is not stored as seen (the next pull compares again).
    ...(others ? {} : { external_version: pushed ? stored.external_version : external.version }),
    local_version: ctx.repos.cards.get(card.id)!.updated_at,
    base_hashes: hashes,
    now,
  });
  ctx.repos.syncConflicts.resolve(conflict.id, choice, now);
  ctx.repos.cardEvents.create({
    card_id: card.id,
    type: 'sync_conflict_resolved',
    actor,
    payload: { field, choice, link_id: link.id, source_id: source.id },
  });
}

/** Longest value text sent to the browser (characters). */
export const MAX_VALUE_TEXT = 2000;

/** A value as plain text for display only (never markup), shortened. */
export function valueText(value: unknown): string {
  let text: string;
  if (value === null || value === undefined) text = '';
  else if (typeof value === 'string') text = value;
  else if (Array.isArray(value) && value.every((v) => typeof v === 'string'))
    text = value.join(', ');
  else text = JSON.stringify(value) ?? '';
  return text.length > MAX_VALUE_TEXT ? `${text.slice(0, MAX_VALUE_TEXT)}…` : text;
}

export interface ConflictValues {
  field: string;
  /** Current card value as text, `null` if the card is gone or archived. */
  local: string | null;
  /** Current external value as text, `null` if it could not be read. */
  external: string | null;
  /** Why `external` is `null`: the system was not readable or the item is gone / not mapped. */
  external_error: 'unreadable' | 'missing' | null;
}

/** Reads both current values of a conflict afresh (the database keeps only hashes, E-40). Writes nothing. */
export async function readConflictValues(
  env: ResolveEnv,
  link: SyncLinkRow,
  board: SyncBoardRow,
  connector: Connector,
  connectorContext: ConnectorContext,
  conflict: SyncConflictRow,
  item: SyncItemRow,
): Promise<ConflictValues> {
  const { ctx } = env;
  if (conflict.field === DELETED_FIELD) {
    return { field: conflict.field, local: null, external: null, external_error: null };
  }
  const field = conflict.field as Target;
  const columns = ctx.repos.columns.listByProject(link.project_id);
  const card = item.card_id ? ctx.repos.cards.get(item.card_id) : undefined;
  const local = localText(columns, card, field);
  let external: ExternalItem | null;
  try {
    external = await fetchExternalItem(
      connector,
      board.external_board_id,
      item.external_id,
      connectorContext,
      env.signal,
    );
  } catch {
    return { field: conflict.field, local, external: null, external_error: 'unreadable' };
  }
  const shown = external ? externalText(columns, link.mapping, external, field) : null;
  if (shown === null) {
    return { field: conflict.field, local, external: null, external_error: 'missing' };
  }
  return { field: conflict.field, local, external: shown, external_error: null };
}

/** Card value of a target as display text (status: the column name), `null` for a gone or archived card. */
export function localText(columns: Column[], card: Card | undefined, field: Target): string | null {
  if (!card || card.archived) return null;
  const raw = localValue(card, field);
  return field === 'status'
    ? valueText(columns.find((c) => c.id === raw)?.name ?? '')
    : valueText(raw);
}

/** External value of a target as display text, `null` if the item has none. */
export function externalText(
  columns: Column[],
  mapping: SyncMapping,
  external: ExternalItem,
  field: Target,
): string | null {
  const raw = mapFields(external.fields, mapping).values.get(field);
  if (raw === undefined) return null;
  if (field !== 'status' || typeof raw !== 'string') return valueText(raw);
  return valueText(resolveStatusColumn(columns, mapping, raw)?.column.name ?? raw);
}
