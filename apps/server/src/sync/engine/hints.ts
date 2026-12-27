/**
 * Hints on a card (`runlane_leads`): the open rows of `sync_conflicts` of its linked items. Reading fetches every
 * external item once and stamps each hint with what was shown (`seen`); settling one refuses if the card or the
 * source shows something else by now. Taking over writes all fields of a call together, dismissing closes the rows
 * (a local change of the card is then sent). Conflicts of other rules are shown and settled the same way. Also
 * lists the card values that did not reach the source.
 */
import type {
  SyncBoardRow,
  SyncConflictRow,
  SyncItemRow,
  SyncLinkRow,
  SyncSourceRow,
} from '@runlane/db';
import type { Card } from '@runlane/shared';
import type { Connector, ConnectorContext, ExternalItem } from '@runlane/sync-sdk';
import type { AppContext } from '../../context.ts';
import { syncActorFor } from '../actor.ts';
import type { CardHintsView } from '../api-ports.ts';
import {
  archiveGone,
  cannotResolve,
  staleHint,
  externalText,
  externalValue,
  fetchExternalItem,
  localText,
  writeValues,
  type ResolveEnv,
} from './conflicts.ts';
import { DELETED_FIELD, GONE_MARK, oldMark, REVIEW_URL, unsentMark } from './leads.ts';
import { hashValue, localValue, mapFields, type Target, type TargetValue } from './mapping.ts';
import { changedTargets, type UnsentReason } from './push.ts';

export type CardHints = CardHintsView;

/** One linked item of the card with its open hints. */
export interface HintGroup {
  link: SyncLinkRow;
  source: SyncSourceRow;
  board: SyncBoardRow;
  item: SyncItemRow;
  conflicts: SyncConflictRow[];
}

/** Opaque stamp of the two values a person saw; `external` is the mapped raw value, `null` if there was none. */
function seenStamp(conflict: SyncConflictRow, card: Card | undefined, external: unknown): string {
  if (conflict.field === DELETED_FIELD) return hashValue([conflict.id, DELETED_FIELD]);
  const local = card ? localValue(card, conflict.field as Target) : null;
  return hashValue([conflict.id, local, external ?? null]);
}

const rawValue = (group: HintGroup, external: ExternalItem | null, field: string): unknown =>
  external ? mapFields(external.fields, group.link.mapping).values.get(field as Target) : null;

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
  /** Whether the connector of a source can write back. */
  canPush: (source: SyncSourceRow) => Promise<boolean>,
): Promise<CardHints> {
  const { ctx } = env;
  const card = ctx.repos.cards.get(cardId);
  const hints: CardHints['hints'] = [];
  const unsent = unsentValues(ctx, groups, card);
  for (const group of groups) {
    if (group.link.direction !== 'import' || !card || card.archived) continue;
    if (group.item.base_hashes[GONE_MARK] === '1' || !(await canPush(group.source))) continue;
    const open = new Set(group.conflicts.map((c) => c.field));
    for (const field of changedTargets(group.link.mapping, group.item.base_hashes, card)) {
      if (open.has(field) || unsent.some((u) => u.field === field)) continue;
      unsent.push({ field, reason: 'import_only', url: null, link_id: group.link.id });
    }
  }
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
        local_changed: false,
        seen: seenStamp(conflict, card, null),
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
      const hash = card ? hashValue(localValue(card, field)) : undefined;
      const base = group.item.base_hashes[`l:${field}`];
      hints.push({
        id: conflict.id,
        field: conflict.field,
        local: localText(columns, card, field),
        external: shown,
        external_error: shown !== null ? null : unreadable ? 'unreadable' : 'missing',
        local_changed: hash !== undefined && base !== undefined && hash !== base,
        seen: seenStamp(conflict, card, rawValue(group, external, conflict.field)),
      });
    }
  }
  const origin = (groups.find((g) => g.conflicts.length > 0) ?? groups[0])?.source;
  return { hints, unsent, source: origin ? { id: origin.id, name: origin.name } : null };
}

/** Card values that are not in the source, from the marks of the items and the outbox. */
function unsentValues(
  ctx: AppContext,
  groups: HintGroup[],
  card: Card | undefined,
): CardHints['unsent'] {
  const found = new Map<string, CardHints['unsent'][number]>();
  for (const { item, link } of groups) {
    // Also for links that never push, so that no run has written it down.
    if (card && !card.archived && item.base_hashes[GONE_MARK] === '1') {
      for (const field of changedTargets(link.mapping, item.base_hashes, card)) {
        found.set(field, { field, reason: 'gone', url: null, link_id: link.id });
      }
    }
    for (const [key, mark] of Object.entries(item.base_hashes)) {
      if (!key.startsWith(unsentMark(''))) continue;
      const field = key.slice(unsentMark('').length);
      const reason = mark.slice(0, mark.indexOf(':')) as UnsentReason;
      if (reason === 'pending' && link.direction !== 'two_way') continue;
      const review = reason === 'waiting_review' || reason === 'review_rejected';
      found.set(field, {
        field,
        reason,
        url: review ? (item.base_hashes[REVIEW_URL] ?? null) : null,
        link_id: link.id,
      });
    }
    const row = ctx.repos.syncOutbox.findByItem(item.id);
    if (!row || !(row.state === 'rejected' || row.state === 'dead' || row.attempts > 0)) continue;
    const reason = row.state === 'rejected' ? 'rejected' : 'unreachable';
    for (const field of row.targets) {
      found.set(field, { field, reason, url: null, link_id: link.id });
    }
  }
  return [...found.values()];
}

export async function resolveHintsNow(
  env: ResolveEnv,
  cardId: string,
  groups: HintGroup[],
  choice: 'external' | 'local',
  /** Hint ID to the `seen` stamp the person had. */
  seen: ReadonlyMap<string, string>,
  actor: string,
  access: ExternalAccess,
): Promise<void> {
  const { ctx } = env;
  const card = ctx.repos.cards.get(cardId);
  if (!card) throw cannotResolve();
  const now = env.now().toISOString();
  const gone = groups.find((g) => g.conflicts.some((c) => c.field === DELETED_FIELD));
  const taking = choice === 'external' && !gone;
  if (taking && card.archived) throw cannotResolve();

  // Everything is read before anything is written: a failure changes nothing.
  const sources = new Map<HintGroup, ExternalItem | null>();
  for (const group of groups) {
    if (group.conflicts.every((c) => c.field === DELETED_FIELD)) continue;
    let external: ExternalItem | null = null;
    try {
      external = await readItem(env, group, access);
    } catch (error) {
      // Dismissing also works while the source is unreadable, if it was so when the hint was shown.
      if (taking) throw error;
    }
    if (taking && !external) throw cannotResolve();
    sources.set(group, external);
  }

  // Both sides must still be what was shown, checked right before writing.
  let latest = ctx.repos.cards.get(cardId)!;
  for (const group of groups) {
    const external = sources.get(group) ?? null;
    for (const conflict of group.conflicts) {
      const stamp = seenStamp(conflict, latest, rawValue(group, external, conflict.field));
      if (seen.get(conflict.id) !== stamp) throw staleHint();
    }
  }

  const read = new Map<HintGroup, { version: string; values: Map<Target, TargetValue> }>();
  for (const [group, external] of sources) {
    if (!external) continue;
    const columns = ctx.repos.columns.listByProject(group.link.project_id);
    const values = new Map<Target, TargetValue>();
    for (const conflict of group.conflicts) {
      const field = conflict.field as Target;
      const value = externalValue(columns, group.link.mapping, external, field);
      if (value !== undefined) values.set(field, value);
      else if (taking) throw cannotResolve();
    }
    read.set(group, { version: external.version, values });
  }

  const first = groups[0];
  if (taking && first) {
    if (latest.archived) throw cannotResolve();
    const values = new Map([...read.values()].flatMap((r) => [...r.values]));
    latest = writeValues(ctx, latest, values, syncActorFor(first.link.id));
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
        // `local`: the source value counts as seen. The base of the card stays, so a local change is still sent.
        if (choice === 'local') {
          hashes[`e:${field}`] = value !== undefined ? hashValue(value) : conflict.external_hash;
          hashes[`l:${field}`] ??= hashValue(localValue(latest, field));
          version ??= conflict.external_version;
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
