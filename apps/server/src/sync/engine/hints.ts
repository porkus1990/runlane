/**
 * Hints on a card (`runlane_leads`): the open rows of `sync_conflicts` of its linked items. Reading fetches every
 * external item once, taking over writes all fields of a call together, dismissing only closes the rows (nothing is
 * sent). Conflicts of other rules are shown and settled the same way.
 */
import type {
  SyncBoardRow,
  SyncConflictRow,
  SyncItemRow,
  SyncLinkRow,
  SyncSourceRow,
} from '@runlane/db';
import type { Connector, ConnectorContext, ExternalItem } from '@runlane/sync-sdk';
import type { AppContext } from '../../context.ts';
import { syncActorFor } from '../actor.ts';
import type { CardHintsView } from '../api-ports.ts';
import {
  archiveGone,
  cannotResolve,
  externalText,
  externalValue,
  fetchExternalItem,
  localText,
  writeValues,
  type ResolveEnv,
} from './conflicts.ts';
import { DELETED_FIELD, oldMark } from './leads.ts';
import { hashValue, localValue, type Target, type TargetValue } from './mapping.ts';

export type CardHints = CardHintsView;

/** One linked item of the card with its open hints. */
export interface HintGroup {
  link: SyncLinkRow;
  source: SyncSourceRow;
  board: SyncBoardRow;
  item: SyncItemRow;
  conflicts: SyncConflictRow[];
}

export type ExternalAccess = (
  source: SyncSourceRow,
) => Promise<{ connector: Connector; context: ConnectorContext }>;

/** Linked items of a card in this project, also those without an open hint (they name the source). */
export function openHints(ctx: AppContext, projectId: string, cardId: string): HintGroup[] {
  const groups: HintGroup[] = [];
  for (const item of ctx.repos.syncItems.listByCard(cardId)) {
    const link = ctx.repos.syncLinks.get(item.link_id);
    if (!link || link.project_id !== projectId) continue;
    const source = ctx.repos.syncSources.get(link.source_id);
    const board = ctx.repos.syncBoards.get(link.board_id);
    if (!source || !board) continue;
    const conflicts = ctx.repos.syncConflicts.listByItem(item.id).filter((c) => c.state === 'open');
    groups.push({ link, source, board, item, conflicts });
  }
  return groups;
}

async function readItem(
  env: ResolveEnv,
  group: HintGroup,
  access: ExternalAccess,
): Promise<ExternalItem | null> {
  const { connector, context } = await access(group.source);
  return fetchExternalItem(
    connector,
    group.board.external_board_id,
    group.item.external_id,
    context,
    env.signal,
  );
}

export async function readHintValues(
  env: ResolveEnv,
  cardId: string,
  groups: HintGroup[],
  access: ExternalAccess,
): Promise<CardHints> {
  const { ctx } = env;
  const card = ctx.repos.cards.get(cardId);
  const hints: CardHints['hints'] = [];
  for (const group of groups) {
    const fields = group.conflicts.filter((c) => c.field !== DELETED_FIELD);
    for (const conflict of group.conflicts) {
      if (conflict.field !== DELETED_FIELD) continue;
      hints.push({
        id: conflict.id,
        field: conflict.field,
        local: null,
        external: null,
        external_error: null,
      });
    }
    if (fields.length === 0) continue;
    let external: ExternalItem | null = null;
    let unreadable = false;
    try {
      external = await readItem(env, group, access);
    } catch {
      unreadable = true;
    }
    const columns = ctx.repos.columns.listByProject(group.link.project_id);
    for (const conflict of fields) {
      const field = conflict.field as Target;
      const shown = external ? externalText(columns, group.link.mapping, external, field) : null;
      hints.push({
        id: conflict.id,
        field: conflict.field,
        local: localText(columns, card, field),
        external: shown,
        external_error: shown !== null ? null : unreadable ? 'unreadable' : 'missing',
      });
    }
  }
  const origin = (groups.find((g) => g.conflicts.length > 0) ?? groups[0])?.source;
  return { hints, source: origin ? { id: origin.id, name: origin.name } : null };
}

export async function resolveHintsNow(
  env: ResolveEnv,
  cardId: string,
  groups: HintGroup[],
  choice: 'external' | 'local',
  actor: string,
  access: ExternalAccess,
): Promise<void> {
  const { ctx } = env;
  const card = ctx.repos.cards.get(cardId);
  if (!card) throw cannotResolve();
  const now = env.now().toISOString();
  const gone = groups.find((g) => g.conflicts.some((c) => c.field === DELETED_FIELD));

  // Everything is read before anything is written: a failure changes nothing.
  const read = new Map<HintGroup, { version: string; values: Map<Target, TargetValue> }>();
  if (choice === 'external' && !gone) {
    if (card.archived) throw cannotResolve();
    for (const group of groups) {
      const external = await readItem(env, group, access);
      if (!external) throw cannotResolve();
      const columns = ctx.repos.columns.listByProject(group.link.project_id);
      const values = new Map<Target, TargetValue>();
      for (const conflict of group.conflicts) {
        const field = conflict.field as Target;
        const value = externalValue(columns, group.link.mapping, external, field);
        if (value === undefined) throw cannotResolve();
        values.set(field, value);
      }
      read.set(group, { version: external.version, values });
    }
  }

  let latest = card;
  const first = groups[0];
  if (read.size > 0 && first) {
    const values = new Map([...read.values()].flatMap((r) => [...r.values]));
    latest = writeValues(ctx, card, values, syncActorFor(first.link.id));
  } else if (choice === 'external' && gone) {
    archiveGone(ctx, gone.link.id, gone.item, card, now);
  }

  for (const group of groups) {
    const stored = ctx.repos.syncItems.get(group.item.id) ?? group.item;
    const hashes = { ...stored.base_hashes };
    const taken = read.get(group);
    let version: string | null = taken?.version ?? null;
    for (const conflict of group.conflicts) {
      if (conflict.field !== DELETED_FIELD) {
        const field = conflict.field as Target;
        const value = taken?.values.get(field);
        // `local`: the source value counts as seen and the card value as handled, so nothing is sent.
        if (choice === 'local') {
          hashes[`e:${field}`] = conflict.external_hash;
          hashes[`l:${field}`] = hashValue(localValue(latest, field));
          version = conflict.external_version;
        } else if (value !== undefined) {
          hashes[`e:${field}`] = hashValue(value);
          hashes[`l:${field}`] = hashValue(localValue(latest, field));
        }
        delete hashes[oldMark(field)];
      }
      ctx.repos.syncConflicts.resolve(conflict.id, choice, now);
      ctx.repos.cardEvents.create({
        card_id: cardId,
        type: 'sync_conflict_resolved',
        actor,
        payload: {
          field: conflict.field,
          choice,
          link_id: group.link.id,
          source_id: group.source.id,
        },
      });
    }
    // `runlane_leads` keeps the version the last pull saw: other fields are still compared by the next one.
    const others = ctx.repos.syncConflicts
      .listByItem(group.item.id)
      .some((c) => c.state === 'open');
    const seen = group.link.conflict_rule !== 'runlane_leads' && !others && version !== null;
    ctx.repos.syncItems.upsert({
      link_id: group.link.id,
      external_id: group.item.external_id,
      ...(seen ? { external_version: version } : {}),
      local_version: ctx.repos.cards.get(cardId)!.updated_at,
      base_hashes: hashes,
      now,
    });
  }
}
