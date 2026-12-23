/**
 * Settling an open conflict (SY-3b). Both current values are read again (the card, and the external item through a
 * pull of the board: the contract has no single-item call), the chosen side is written to the other, the base
 * values are updated and the conflict is closed. The audit entry is written by the route, not here.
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
import { moveCard, updateCard } from '../../board/cards.ts';
import type { AppContext } from '../../context.ts';
import { AppError } from '../../errors.ts';
import { syncActorFor } from '../actor.ts';
import { hashValue, localValue, mapFields, resolveStatusColumn, type Target } from './mapping.ts';
import { planItem, recordApplied, type PushCounts } from './push.ts';

const MAX_PAGES = 1000;

const cannotResolve = () =>
  new AppError(
    409,
    'sync.cannot_resolve',
    'Der Konflikt lässt sich gerade nicht lösen (Karte archiviert oder Element extern nicht mehr lesbar).',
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
  if (!card || card.archived) throw cannotResolve();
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
  let extValue = mapFields(external.fields, link.mapping).values.get(field);
  if (field === 'status' && typeof extValue === 'string') {
    extValue = resolveStatusColumn(columns, link.mapping, extValue)?.column.id;
  }
  if (extValue === undefined) throw cannotResolve();

  const now = env.now().toISOString();
  const syncActor = syncActorFor(link.id);
  const extHash = hashValue(extValue);
  let pushed = false;
  let localHash: string | null = null;

  if (choice === 'external') {
    let latest: typeof card;
    switch (field) {
      case 'status':
        latest = moveCard(ctx, card.id, { column_id: extValue as string }, syncActor);
        break;
      case 'title':
        latest = updateCard(ctx, card.id, { title: extValue as string }, syncActor);
        break;
      case 'text':
        latest = updateCard(ctx, card.id, { body: extValue as string }, syncActor);
        break;
      case 'priority':
        latest = updateCard(
          ctx,
          card.id,
          { priority: extValue as typeof card.priority },
          syncActor,
        );
        break;
      case 'labels':
        latest = updateCard(ctx, card.id, { labels: extValue as string[] }, syncActor);
        break;
      case 'type':
        latest = updateCard(ctx, card.id, { kind: extValue as typeof card.kind }, syncActor);
        break;
      default:
        latest = updateCard(
          ctx,
          card.id,
          { fields: { ...card.fields, [field.slice('custom:'.length)]: extValue } },
          syncActor,
        );
    }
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
  const field = conflict.field as Target;
  const columns = ctx.repos.columns.listByProject(link.project_id);
  const card = item.card_id ? ctx.repos.cards.get(item.card_id) : undefined;
  let local: string | null = null;
  if (card && !card.archived) {
    const raw = localValue(card, field);
    local =
      field === 'status'
        ? valueText(columns.find((c) => c.id === raw)?.name ?? '')
        : valueText(raw);
  }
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
  const raw = external ? mapFields(external.fields, link.mapping).values.get(field) : undefined;
  if (raw === undefined) {
    return { field: conflict.field, local, external: null, external_error: 'missing' };
  }
  let shown: unknown = raw;
  if (field === 'status' && typeof raw === 'string') {
    const choice = resolveStatusColumn(columns, link.mapping, raw);
    shown = choice?.column.name ?? raw;
  }
  return { field: conflict.field, local, external: valueText(shown), external_error: null };
}
