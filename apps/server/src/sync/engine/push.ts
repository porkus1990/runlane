/**
 * Push of one link (SY-3b): local changes of linked cards go to the external system through the outbox.
 *
 * - Only for `two_way` links and connectors with the capability `push`.
 * - A change is a field whose current local value differs from the local base hash (`l:<target>`). What the sync
 *   itself wrote is already part of the base (pull stores it), so changes made as `sync:*` never count (no echo).
 * - Only fields the mapping lets through are sent (`isFieldWritable`: allowlist, and `protected` wins).
 * - One change per item with an idempotency key that is stable for the same local change (link, item, fields and
 *   their base and current hashes); a replay never applies twice.
 * - Results: `applied` updates the base, `conflict` waits for a fresh pull (the conflict rule is applied there),
 *   `rejected` is final (no retry, fixed code), retryable failures back off and end as a dead letter.
 * - Under `runlane_leads` an open hint holds back its field only, until someone decides; the status is always sent
 *   (Runlane wins) and a pushed field closes its hint.
 * - What cannot be told to the source stays marked on the item (`u:<target>`) and is shown at the card.
 */
import { backoffMs } from '@runlane/providers';
import type {
  SyncBoardRow,
  SyncItemRow,
  SyncLinkRow,
  SyncOutboxRow,
  SyncSourceRow,
} from '@runlane/db';
import { isFieldWritable, type Card, type Column, type SyncMapping } from '@runlane/shared';
import {
  isSyncError,
  pushResultSchema,
  SYNC_LIMITS,
  SyncError,
  type Change,
  type Connector,
  type ConnectorContext,
  type ChangeResult,
  type JsonValue,
} from '@runlane/sync-sdk';
import type { AppContext } from '../../context.ts';
import {
  DELETED_FIELD,
  GONE_MARK,
  oldMark,
  REREAD_MARK,
  sentMark,
  statusMark,
  unsentMark,
} from './leads.ts';
import { addSystemComment } from '../../board/system-comments.ts';
import {
  hashValue,
  localValue,
  mapFields,
  resolveStatusColumn,
  type Target,
  type TargetValue,
} from './mapping.ts';
import { recordPush } from './stats.ts';

const MAX_BACKOFF_MS = 60 * 60_000;
const MAX_COMMENT_PUSH = 200;

export type PushCounts = Record<string, number>;

export interface PushEnv {
  ctx: AppContext;
  now: () => Date;
  signal: AbortSignal;
  heartbeat: () => void;
  maxAttempts: number;
  backoffBaseMs: number;
  random?: (() => number) | undefined;
  /** Dead letter reached (operator alert). */
  onDead?: (() => void) | undefined;
}

export interface PushResult {
  counts: PushCounts;
  /** Changes the external side refused because it changed in the meantime: a new pull has to run first. */
  conflicts: number;
  /** An error class that stopped sending (retryable ones are handled in the outbox), `null` if none. */
  retryAfterMs: number | null;
}

function bump(counts: PushCounts, key: string, by = 1): void {
  counts[key] = (counts[key] ?? 0) + by;
}

export interface PlannedTarget {
  target: Target;
  external: string;
  value: JsonValue;
  /** Local hash now (what is sent) and the external hash a later pull will compute for the sent value. */
  localHash: string;
  extHash: string;
}

export interface PlannedChange {
  item: SyncItemRow;
  card: Card;
  op: 'update' | 'delete';
  targets: PlannedTarget[];
  change: Change;
  /** The link follows `runlane_leads`: the applied change is remembered for the reading back. */
  leads: boolean;
}

/** External field that carries a target and may be written, or `null`. */
function writableField(mapping: SyncMapping, target: Target): string | null {
  if (target === 'status') {
    return mapping.status_field !== null && isFieldWritable(mapping, mapping.status_field)
      ? mapping.status_field
      : null;
  }
  for (const entry of mapping.fields) {
    const name = 'custom' in entry.target ? `custom:${entry.target.custom}` : entry.target.field;
    if (name === target && isFieldWritable(mapping, entry.external)) return entry.external;
  }
  return null;
}

/** Targets named by the mapping (card fields, free fields, and the status). */
function mappedTargets(mapping: SyncMapping): Target[] {
  const out = new Set<Target>();
  for (const entry of mapping.fields) {
    out.add(
      ('custom' in entry.target ? `custom:${entry.target.custom}` : entry.target.field) as Target,
    );
  }
  if (mapping.status_field !== null) out.add('status');
  return [...out];
}

/** External status text for a column: the entry that a pull would map back to exactly this column. */
function externalStatus(
  columns: Column[],
  mapping: SyncMapping,
  column: Column,
  memo: Map<string, string | null>,
): string | null {
  if (memo.has(column.id)) return memo.get(column.id) ?? null;
  let found: string | null = null;
  for (const entry of mapping.statuses) {
    if (resolveStatusColumn(columns, mapping, entry.external)?.column.id === column.id) {
      found = entry.external;
      break;
    }
  }
  memo.set(column.id, found);
  return found;
}

export type UnsentReason =
  | 'unknown_status'
  | 'rejected'
  | 'waiting_review'
  | 'review_rejected'
  | 'unreachable'
  /** The link may write it since a moment ago; it goes with the next run. */
  | 'pending'
  /** The item is gone in the source. */
  | 'gone'
  /** The link only reads; turned to two-way the value would be sent. Found when read, never stored. */
  | 'import_only';

export interface PlanEnv {
  columns: Column[];
  canDelete: boolean;
  statusMemo: Map<string, string | null>;
}

/** Writable targets whose card value differs from what was last synchronised. */
export function changedTargets(
  mapping: SyncMapping,
  hashes: Record<string, string>,
  card: Card,
): Target[] {
  return mappedTargets(mapping).filter((target) => {
    const base = hashes[`l:${target}`];
    return (
      writableField(mapping, target) !== null &&
      base !== undefined &&
      hashValue(localValue(card, target)) !== base
    );
  });
}

/**
 * The change one item needs, or `null`. Pure: reads nothing from the database except what is passed in.
 * `only` restricts the change to one target (conflict resolution).
 */
export function planItem(
  env: PlanEnv,
  link: Pick<SyncLinkRow, 'id' | 'mapping' | 'conflict_rule'>,
  item: SyncItemRow,
  card: Card,
  counts: PushCounts,
  only?: string,
  /** Targets that wait for a person (open hint): not sent. */
  held?: ReadonlySet<string>,
  /** Filled with the card values that cannot be told to the source. */
  unsent?: Map<Target, UnsentReason>,
): PlannedChange | null {
  const hashes = item.base_hashes;
  const mapping = link.mapping;
  if (item.external_version === null) return null;
  // Nothing is sent to an item that disappeared in the source; a change made here stays visible.
  if (hashes[GONE_MARK] === '1') {
    if (!card.archived) {
      for (const target of changedTargets(mapping, hashes, card)) unsent?.set(target, 'gone');
    }
    return null;
  }
  const leads = link.conflict_rule === 'runlane_leads';

  if (card.archived) {
    if (!mapping.propagate_delete || !env.canDelete || hashes['x:archived'] === '1') return null;
    if (only !== undefined) return null;
    const key = hashValue(['sync-push', link.id, item.id, 'delete']);
    return {
      item,
      card,
      op: 'delete',
      targets: [],
      leads,
      change: {
        idempotencyKey: key,
        op: 'delete',
        externalId: item.external_id,
        baseVersion: item.external_version,
        fields: {},
      },
    };
  }

  const targets: PlannedTarget[] = [];
  for (const target of mappedTargets(mapping)) {
    if ((only !== undefined && target !== only) || held?.has(target)) continue;
    const external = writableField(mapping, target);
    if (external === null) continue;
    const base = hashes[`l:${target}`];
    if (base === undefined) continue; // never synchronised: nothing to compare with
    const current = localValue(card, target);
    const localHash = hashValue(current);
    if (localHash === base) continue;

    let value: TargetValue = current;
    let extHash: string;
    if (target === 'status') {
      const column = env.columns.find((c) => c.id === card.column_id);
      // Back to a column the source was seen in: its own word for it, not just the first mapped one.
      const seen = column ? hashes[statusMark(column.id)] : undefined;
      const status = !column
        ? null
        : seen !== undefined &&
            resolveStatusColumn(env.columns, mapping, seen)?.column.id === column.id
          ? seen
          : externalStatus(env.columns, mapping, column, env.statusMemo);
      if (status === null) {
        bump(counts, 'unmapped_status');
        unsent?.set(target, 'unknown_status');
        continue;
      }
      value = status;
      // A pull maps the status back to this very column (checked in `externalStatus`).
      extHash = hashValue(card.column_id);
    } else {
      const mapped = mapFields({ [external]: current as JsonValue }, mapping).values.get(target);
      if (mapped === undefined) {
        bump(counts, 'invalid_value');
        unsent?.set(target, 'rejected');
        continue;
      }
      extHash = hashValue(mapped);
    }
    targets.push({ target, external, value: value as JsonValue, localHash, extHash });
  }
  if (targets.length === 0) return null;

  const key = hashValue([
    'sync-push',
    link.id,
    item.id,
    'update',
    ...targets
      .map((t) => `${t.target}:${hashes[`l:${t.target}`]}:${t.localHash}`)
      .sort((a, b) => (a < b ? -1 : 1)),
  ]);
  const fields: Record<string, JsonValue> = {};
  for (const t of targets) fields[t.external] = t.value;
  return {
    item,
    card,
    op: 'update',
    targets,
    leads,
    change: {
      idempotencyKey: key,
      op: 'update',
      externalId: item.external_id,
      baseVersion: item.external_version,
      fields,
    },
  };
}

/**
 * Stores what an applied change did: new version, both sides' base for the sent fields. Fields the connector left
 * out (`skipped`, external names) keep their external base: the card value is only acknowledged as handled.
 */
export function recordApplied(
  ctx: AppContext,
  planned: PlannedChange,
  result: Extract<ChangeResult, { status: 'applied' }>,
  now: string,
): void {
  const latest = ctx.repos.syncItems.get(planned.item.id) ?? planned.item;
  const hashes = { ...latest.base_hashes };
  const skipped = new Set(result.skipped ?? []);
  if (planned.op === 'delete') hashes['x:archived'] = '1';
  for (const t of planned.targets) {
    hashes[`l:${t.target}`] = t.localHash;
    delete hashes[unsentMark(t.target)];
    delete hashes[sentMark(t.target)];
    if (skipped.has(t.external)) {
      // The source has no place for it: handled, but it stays visible as not reported.
      hashes[unsentMark(t.target)] = `unknown_status:${t.localHash}`;
      continue;
    }
    if (planned.leads) hashes[sentMark(t.target)] = t.extHash;
    if (t.target === 'status') hashes[statusMark(planned.card.column_id)] = String(t.value);
    const before = hashes[`e:${t.target}`];
    if (planned.leads && before !== undefined && before !== t.extHash) {
      hashes[oldMark(t.target)] ??= before;
    }
    hashes[`e:${t.target}`] = t.extHash;
  }
  if (planned.leads && planned.op === 'update') hashes[REREAD_MARK] = result.version;
  ctx.repos.syncItems.upsert({
    link_id: latest.link_id,
    external_id: latest.external_id,
    external_version: result.version,
    base_hashes: hashes,
    now,
  });
  if (!planned.leads) return;
  const sent = new Set<string>(
    planned.targets.filter((t) => !skipped.has(t.external)).map((t) => t.target),
  );
  for (const hint of ctx.repos.syncConflicts.listByItem(latest.id)) {
    // Both sides are equal now: the hint is settled by the card value.
    if (hint.state === 'open' && hint.field !== DELETED_FIELD && sent.has(hint.field)) {
      ctx.repos.syncConflicts.resolve(hint.id, 'local', now);
      // A status of the source that nobody took over is being replaced: keep that in the card.
      if (hint.field === 'status') noteReplacedStatus(ctx, planned, hint.external_hash);
    }
  }
}

function noteReplacedStatus(ctx: AppContext, planned: PlannedChange, replacedHash: string): void {
  const column = ctx.repos.columns
    .listByProject(planned.card.project_id)
    .find((c) => hashValue(c.id) === replacedHash);
  if (column)
    addSystemComment(ctx, planned.card.id, 'sync.status_replaced', { status: column.name });
}

/** The item's marks brought up to date with what cannot be sent now, or `null` if they already are. */
export function unsentHashes(
  item: SyncItemRow,
  card: Card,
  found: Map<Target, UnsentReason>,
): Record<string, string> | null {
  const hashes = { ...item.base_hashes };
  let changed = false;
  for (const [key, mark] of Object.entries(hashes)) {
    if (!key.startsWith(unsentMark(''))) continue;
    const target = key.slice(unsentMark('').length) as Target;
    const current = hashValue(localValue(card, target));
    // Waiting to be sent ends as well once both sides hold the same value.
    const settled = mark.startsWith('pending:') && item.base_hashes[`l:${target}`] === current;
    if (settled || mark.slice(mark.indexOf(':') + 1) !== current) {
      delete hashes[key];
      changed = true;
    }
  }
  for (const [target, reason] of found) {
    const mark = `${reason}:${hashValue(localValue(card, target))}`;
    if (hashes[unsentMark(target)] === mark) continue;
    hashes[unsentMark(target)] = mark;
    changed = true;
  }
  return changed ? hashes : null;
}

/** Keeps the `u:` marks of one item true: dropped once the card value changed, added for what was just planned. */
function markUnsent(
  ctx: AppContext,
  item: SyncItemRow,
  card: Card,
  found: Map<Target, UnsentReason>,
  now: string,
): SyncItemRow {
  const hashes = unsentHashes(item, card, found);
  if (!hashes) return item;
  return ctx.repos.syncItems.upsert({
    link_id: item.link_id,
    external_id: item.external_id,
    base_hashes: hashes,
    now,
  }).row;
}

export async function pushLink(
  env: PushEnv,
  link: SyncLinkRow,
  source: SyncSourceRow,
  board: SyncBoardRow,
  connector: Connector,
  connectorContext: ConnectorContext,
  options: { retryDead?: boolean } = {},
): Promise<PushResult> {
  const { ctx } = env;
  const counts: PushCounts = {};
  const result: PushResult = { counts, conflicts: 0, retryAfterMs: null };
  const capabilities = new Set(connector.describe().capabilities);
  if (link.direction !== 'two_way' || !capabilities.has('push') || !connector.push) return result;

  const now = env.now().toISOString();
  if (options.retryDead) {
    for (const row of ctx.repos.syncOutbox.listByLink(link.id)) {
      if (row.state === 'dead') {
        ctx.repos.syncOutbox.update(row.id, {
          state: 'pending',
          attempts: 0,
          next_attempt_at: null,
          last_error_code: null,
        });
      }
    }
  }

  const planEnv: PlanEnv = {
    columns: ctx.repos.columns.listByProject(link.project_id),
    canDelete: capabilities.has('delete'),
    statusMemo: new Map(),
  };

  // 1. Plan: which items have a local change; the outbox row of an item follows the plan.
  const due: { row: SyncOutboxRow; planned: PlannedChange }[] = [];
  const hinted = new Map<string, Set<string>>();
  if (link.conflict_rule === 'runlane_leads') {
    for (const hint of ctx.repos.syncConflicts.listOpenByLink(link.id)) {
      // The status belongs to Runlane: it is sent even with an open hint.
      if (hint.field === 'status' || hint.field === DELETED_FIELD) continue;
      hinted.set(hint.item_id, (hinted.get(hint.item_id) ?? new Set()).add(hint.field));
    }
  }
  for (let item of ctx.repos.syncItems.listByLink(link.id)) {
    if (env.signal.aborted) throw new SyncError('transient', 'Run was aborted.');
    const card = item.card_id ? ctx.repos.cards.get(item.card_id) : undefined;
    if (!card) continue;
    if (
      link.conflict_rule !== 'runlane_leads' &&
      ctx.repos.syncConflicts.listByItem(item.id).some((c) => c.state === 'open')
    ) {
      // A person decides first; what is queued stays queued.
      bump(counts, 'skipped_conflict');
      continue;
    }
    const unsent = new Map<Target, UnsentReason>();
    const held = hinted.get(item.id);
    let planned = planItem(planEnv, link, item, card, counts, undefined, held, unsent);
    const marked = markUnsent(ctx, item, card, unsent, now);
    if (planned && marked !== item) planned = { ...planned, item: marked };
    item = marked;
    if (!planned) {
      ctx.repos.syncOutbox.deleteByItem(item.id);
      continue;
    }
    const { row } = ctx.repos.syncOutbox.put({
      link_id: link.id,
      item_id: item.id,
      op: planned.op,
      targets: planned.targets.map((t) => t.target),
      idempotency_key: planned.change.idempotencyKey,
    });
    if (row.state === 'pending' && (row.next_attempt_at === null || row.next_attempt_at <= now)) {
      due.push({ row, planned });
    } else if (row.state === 'rejected') bump(counts, 'rejected_open');
    else if (row.state === 'dead') bump(counts, 'dead_open');
    else bump(counts, 'waiting');
  }

  // 2. Send in batches.
  for (let at = 0; at < due.length; at += SYNC_LIMITS.maxChangesPerPush) {
    if (env.signal.aborted) throw new SyncError('transient', 'Run was aborted.');
    const batch = due.slice(at, at + SYNC_LIMITS.maxChangesPerPush);
    let results: ChangeResult[];
    try {
      const raw = await connector.push(
        { boardId: board.external_board_id, changes: batch.map((b) => b.planned.change) },
        connectorContext,
      );
      const parsed = pushResultSchema.safeParse(raw);
      if (!parsed.success || parsed.data.length !== batch.length) {
        throw new SyncError('permanent', 'The connector returned an invalid push result.');
      }
      results = parsed.data;
    } catch (error) {
      if (isSyncError(error) && error.retryable) {
        failBatch(env, source, link, batch, error, counts);
        result.retryAfterMs = error.retryAfterMs ?? 0;
        break; // the rest waits for the next run; no hammering
      }
      throw error;
    }
    env.heartbeat();
    batch.forEach(({ row, planned }, index) => {
      const outcome = results[index]!;
      if (outcome.idempotencyKey !== planned.change.idempotencyKey) {
        throw new SyncError('permanent', 'The connector mixed up the results of a push.');
      }
      applyResult(env, source, row, planned, outcome, counts, result);
    });
  }

  // 3. Comments written by people (capability `comments`).
  if (capabilities.has('comments') && connector.addComment && result.retryAfterMs === null) {
    await pushComments(env, link, board, connector, connectorContext, counts);
  }
  return result;
}

function applyResult(
  env: PushEnv,
  source: SyncSourceRow,
  row: SyncOutboxRow,
  planned: PlannedChange,
  outcome: ChangeResult,
  counts: PushCounts,
  result: PushResult,
): void {
  const { ctx } = env;
  const now = env.now().toISOString();
  switch (outcome.status) {
    case 'applied':
      recordApplied(ctx, planned, outcome, now);
      // The source has no place for the value (e.g. no column for the status): counted, not a failed run.
      if (outcome.skipped?.length) bump(counts, 'unmapped_status', outcome.skipped.length);
      ctx.repos.syncOutbox.delete(row.id);
      // Nothing of it arrived: that is not a push.
      if (planned.targets.length > 0) {
        const left = new Set(outcome.skipped ?? []);
        if (planned.targets.every((t) => left.has(t.external))) return;
      }
      bump(counts, 'pushed');
      recordPush(ctx, source.connector, 'applied');
      return;
    case 'conflict':
      // The external side changed since we read it: pull again, the conflict rule is applied there.
      ctx.repos.syncOutbox.update(row.id, { next_attempt_at: null, last_error_code: outcome.code });
      result.conflicts += 1;
      bump(counts, 'push_conflict');
      recordPush(ctx, source.connector, 'conflict');
      return;
    case 'rejected':
      // Final: the same change is never sent again (a new local edit makes a new key).
      ctx.repos.syncOutbox.update(row.id, {
        state: 'rejected',
        next_attempt_at: null,
        last_error_code: outcome.code,
      });
      bump(counts, 'push_rejected');
      bump(counts, `push_rejected_${outcome.code}`);
      recordPush(ctx, source.connector, 'rejected');
      return;
  }
}

/** A retryable failure of a whole call: every change of the batch gets one attempt more and a later time. */
function failBatch(
  env: PushEnv,
  source: SyncSourceRow,
  link: SyncLinkRow,
  batch: { row: SyncOutboxRow; planned: PlannedChange }[],
  error: SyncError,
  counts: PushCounts,
): void {
  const { ctx } = env;
  const nowMs = env.now().getTime();
  for (const { row } of batch) {
    const attempts = row.attempts + 1;
    if (attempts >= env.maxAttempts) {
      ctx.repos.syncOutbox.update(row.id, {
        state: 'dead',
        attempts,
        next_attempt_at: null,
        last_error_code: error.kind,
      });
      ctx.repos.auditLog.create({
        actor: 'system',
        action: 'sync.push_dead',
        target: link.id,
        details: { source_id: source.id, item_id: row.item_id, code: error.kind },
      });
      bump(counts, 'push_dead');
      recordPush(ctx, source.connector, 'dead');
      env.onDead?.();
      continue;
    }
    const wait =
      error.kind === 'rate_limited'
        ? Math.max(error.retryAfterMs ?? 0, 1000)
        : Math.min(MAX_BACKOFF_MS, backoffMs(attempts - 1, env.backoffBaseMs, env.random));
    ctx.repos.syncOutbox.update(row.id, {
      attempts,
      next_attempt_at: new Date(nowMs + wait).toISOString(),
      last_error_code: error.kind,
    });
    bump(counts, 'push_retry');
    recordPush(ctx, source.connector, 'retry');
  }
}

/** Comments of people on linked cards, each one once; failures of a single comment never block the board. */
async function pushComments(
  env: PushEnv,
  link: SyncLinkRow,
  board: SyncBoardRow,
  connector: Connector,
  connectorContext: ConnectorContext,
  counts: PushCounts,
): Promise<void> {
  const { ctx } = env;
  const items = new Map(ctx.repos.syncItems.listByLink(link.id).map((i) => [i.id, i]));
  let sent = 0;
  for (const entry of ctx.repos.syncItems.listUserComments(link.id)) {
    const item = items.get(entry.item_id);
    if (!item || item.base_hashes[`lc:${entry.comment_id}`] !== undefined) continue;
    if (item.base_hashes[GONE_MARK] === '1') continue;
    if (sent >= MAX_COMMENT_PUSH || env.signal.aborted) break;
    sent += 1;
    let mark = '1';
    let postedId: string | null = null;
    try {
      const posted = await connector.addComment!(
        {
          boardId: board.external_board_id,
          externalId: item.external_id,
          idempotencyKey: hashValue(['sync-comment', link.id, item.id, entry.comment_id]),
          body: entry.body,
        },
        connectorContext,
      );
      postedId = posted.commentId;
    } catch (error) {
      if (isSyncError(error) && error.retryable) {
        bump(counts, 'comment_retry');
        return; // later
      }
      if (isSyncError(error) && (error.kind === 'permanent' || error.kind === 'not_found')) {
        mark = 'x';
        bump(counts, 'comment_failed');
      } else throw error;
    }
    if (mark === '1') bump(counts, 'comments_pushed');
    const latest = ctx.repos.syncItems.get(item.id) ?? item;
    ctx.repos.syncItems.upsert({
      link_id: link.id,
      external_id: item.external_id,
      base_hashes: {
        ...latest.base_hashes,
        [`lc:${entry.comment_id}`]: mark,
        // The comment as the system lists it later is our own: the pull must not import it again (no echo).
        ...(postedId ? { [`c:${postedId}`]: '1' } : {}),
      },
      now: env.now().toISOString(),
    });
    items.set(item.id, ctx.repos.syncItems.get(item.id) ?? item);
  }
}
