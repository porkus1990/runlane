/**
 * Dry run of one link (SY-3b): what a run would change, computed from reads only. The connector is read like in a
 * pull (the cursor is never stored), nothing is written to cards, items, runs, conflicts or the outbox. The decision
 * per field follows `pull.ts` (`updateFromItem`); a change there must be mirrored here (tests compare both).
 */
import type { SyncBoardRow, SyncLinkRow } from '@runlane/db';
import type { Card, Column } from '@runlane/shared';
import {
  pullPageSchema,
  SyncError,
  type Connector,
  type ConnectorContext,
  type ExternalItem,
} from '@runlane/sync-sdk';
import type { AppContext } from '../../context.ts';
import type { PreviewChange, SyncPreview } from '../api-ports.ts';
import { decideLeads, DELETED_FIELD, GONE_MARK, oldMark, REREAD_MARK } from './leads.ts';
import {
  hashValue,
  localValue,
  mapFields,
  resolveStatusColumn,
  type Target,
  type TargetValue,
} from './mapping.ts';
import { cardsFromBoard } from './pull.ts';
import { planItem } from './push.ts';

/** Pages read at most; beyond that the result is reported as cut short. */
const PREVIEW_MAX_PAGES = 100;
const MAX_TITLE = 200;

type Verdict = 'skip' | 'same' | 'take' | 'keep' | 'conflict';

/** Decision for one field, the pure counterpart of the field loop in `pull.ts`. */
export function decideField(
  rule: SyncLinkRow['conflict_rule'],
  hashes: { baseExt: string | undefined; baseLoc: string | undefined; ext: string; loc: string },
  openConflict: boolean,
  externalUpdatedAt: string,
  cardUpdatedAt: string,
): Verdict {
  const { baseExt, baseLoc, ext, loc } = hashes;
  if (ext === baseExt && !openConflict) return 'skip';
  if (ext === loc) return 'same';
  const localChanged = baseLoc === undefined ? loc !== ext : loc !== baseLoc;
  if (!localChanged) return 'take';
  switch (rule) {
    case 'external_wins':
      return 'take';
    case 'local_wins':
      return 'keep';
    case 'latest_wins':
      return Date.parse(externalUpdatedAt) >= Date.parse(cardUpdatedAt) ? 'take' : 'keep';
    case 'manual':
    case 'runlane_leads':
      return 'conflict';
  }
}

export interface PreviewEnv {
  ctx: AppContext;
  signal: AbortSignal;
}

export async function previewLinkNow(
  env: PreviewEnv,
  link: SyncLinkRow,
  board: SyncBoardRow,
  connector: Connector,
  connectorContext: ConnectorContext,
  limit: number,
): Promise<SyncPreview> {
  const { ctx } = env;
  const changes: PreviewChange[] = [];
  let total = 0;
  let truncated = false;
  const add = (
    kind: PreviewChange['kind'],
    externalId: string,
    title: string,
    fields: string[],
  ) => {
    total += 1;
    if (changes.length < limit) {
      changes.push({
        kind,
        external_id: externalId,
        title: title.slice(0, MAX_TITLE),
        fields: fields.slice(0, 50),
      });
    }
  };
  const project = ctx.repos.projects.get(link.project_id);
  if (!project) throw new SyncError('permanent', 'Target project is gone.');
  const columns = ctx.repos.columns.listByProject(project.id);
  const leads = link.conflict_rule === 'runlane_leads';
  const capabilities = new Set(connector.describe().capabilities);
  const boardCards = cardsFromBoard(ctx, link, link.source_id, board.external_board_id);
  const earlier: Earlier = {
    cards: boardCards,
    canPush: connector.push !== undefined && capabilities.has('push'),
  };

  let cursor: string | null = null;
  for (let page = 0; ; page += 1) {
    if (env.signal.aborted) throw new SyncError('transient', 'Run was aborted.');
    if (page >= PREVIEW_MAX_PAGES) {
      truncated = true;
      break;
    }
    const parsed = pullPageSchema.safeParse(
      await connector.pull(
        { boardId: board.external_board_id, cursor, since: null },
        connectorContext,
      ),
    );
    if (!parsed.success)
      throw new SyncError('permanent', 'The connector returned an invalid page.');
    if (parsed.data.truncated) truncated = true;
    const known = new Map(
      ctx.repos.syncItems
        .listByExternalIds(
          link.id,
          parsed.data.items.map((i) => i.externalId),
        )
        .map((row) => [row.external_id, row]),
    );
    for (const item of parsed.data.items) {
      const existing = known.get(item.externalId);
      const card = existing?.card_id ? ctx.repos.cards.get(existing.card_id) : undefined;
      previewItem(ctx, link, columns, item, existing, card, earlier, add);
    }
    cursor = parsed.data.nextCursor;
    if (cursor === null) break;
  }

  // Local changes that a run would send (two-way links only; the engine decides the same way).
  if (link.direction === 'two_way' && connector.describe().capabilities.includes('push')) {
    const planEnv = {
      columns,
      canDelete: connector.describe().capabilities.includes('delete'),
      statusMemo: new Map<string, string | null>(),
    };
    const open = new Set(
      ctx.repos.syncConflicts.listOpenByLink(link.id).map((conflict) => conflict.item_id),
    );
    for (const item of ctx.repos.syncItems.listByLink(link.id)) {
      const card = item.card_id ? ctx.repos.cards.get(item.card_id) : undefined;
      if (!card || (!leads && open.has(item.id))) continue;
      // As in the push: a field with an open hint waits, the status does not.
      const held = new Set(
        link.conflict_rule === 'runlane_leads'
          ? ctx.repos.syncConflicts
              .listByItem(item.id)
              .filter((c) => c.state === 'open' && c.field !== 'status')
              .map((c) => c.field)
          : [],
      );
      const planned = planItem(planEnv, link, item, card, {}, undefined, held);
      if (!planned) continue;
      add(
        'push',
        item.external_id,
        card.title,
        planned.op === 'delete' ? ['delete'] : planned.targets.map((t) => t.target),
      );
    }
  }
  return { changes, total, truncated };
}

interface Earlier {
  /** Cards already created from this board (external ID to card ID): linked again, not created. */
  cards: Map<string, string>;
  canPush: boolean;
}

function previewItem(
  ctx: AppContext,
  link: SyncLinkRow,
  columns: Column[],
  item: ExternalItem,
  existing: ReturnType<AppContext['repos']['syncItems']['get']>,
  card: Card | undefined,
  earlier: Earlier,
  add: (kind: PreviewChange['kind'], id: string, title: string, fields: string[]) => void,
): void {
  const mapped = mapFields(item.fields, link.mapping);
  const title =
    typeof mapped.values.get('title') === 'string' ? (mapped.values.get('title') as string) : '';
  const leads = link.conflict_rule === 'runlane_leads';
  if (item.deleted) {
    if (!card || card.archived || !existing) return;
    if (!leads) add('archive', item.externalId, card.title, []);
    else if (existing.base_hashes[GONE_MARK] !== '1') {
      add('conflict', item.externalId, card.title, [DELETED_FIELD]);
    }
    return;
  }
  if (!existing || !card) {
    // A card from an earlier link is taken up again.
    if (!earlier.cards.has(item.externalId)) {
      add('create', item.externalId, title, [...mapped.values.keys()]);
    }
    return;
  }
  if (card.archived || existing.external_version === item.version) return;
  if (leads && existing.base_hashes[REREAD_MARK] === item.version) return;
  const planEnv = { columns, canDelete: false, statusMemo: new Map<string, string | null>() };

  const take: string[] = [];
  const conflicts: string[] = [];
  const open = new Set(
    ctx.repos.syncConflicts
      .listByItem(existing.id)
      .filter((c) => c.state === 'open')
      .map((c) => c.field),
  );
  for (const [target, value] of mapped.values) {
    let ext: TargetValue = value;
    if (target === 'status') {
      const choice = resolveStatusColumn(columns, link.mapping, value as string);
      if (!choice) continue;
      ext = choice.column.id;
    }
    if (leads) {
      const hashes = existing.base_hashes;
      const verdictLeads = decideLeads({
        target,
        ext: hashValue(ext),
        loc: hashValue(localValue(card, target)),
        baseExt: hashes[`e:${target}`],
        baseLoc: hashes[`l:${target}`],
        before: hashes[oldMark(target)],
        willSend: () =>
          link.direction === 'two_way' &&
          earlier.canPush &&
          planItem(
            planEnv,
            link,
            { ...existing, external_version: item.version },
            card,
            {},
            target,
          ) !== null,
      });
      if (verdictLeads === 'take') take.push(target);
      else if (verdictLeads === 'hint') conflicts.push(target);
      continue;
    }
    const verdict = decideField(
      link.conflict_rule,
      {
        baseExt: existing.base_hashes[`e:${target}`],
        baseLoc: existing.base_hashes[`l:${target}`],
        ext: hashValue(ext),
        loc: hashValue(localValue(card, target as Target)),
      },
      open.has(target),
      item.updatedAt,
      card.updated_at,
    );
    if (verdict === 'take') take.push(target);
    else if (verdict === 'conflict') conflicts.push(target);
  }
  if (take.length > 0) add('update', item.externalId, title || card.title, take);
  if (conflicts.length > 0) add('conflict', item.externalId, title || card.title, conflicts);
}
