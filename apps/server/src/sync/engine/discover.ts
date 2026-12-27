/**
 * Board discovery of one source (SY-3a): `listBoards` page by page, `sync_boards` upsert, new boards handled by the
 * source's behavior: `propose` (default, only listed), `auto_create` (project with the standard columns, never with
 * a trigger, and a link with the profile's mapping), `ignore`. Audit `sync.board_discovered` carries ids only.
 */
import {
  createRepositories,
  sortKeyBetween,
  type SyncBoardRow,
  type SyncItemRow,
  type SyncSourceRow,
} from '@runlane/db';
import { DEFAULT_COLUMNS, type Project } from '@runlane/shared';
import {
  boardPageSchema,
  pullPageSchema,
  isSyncError,
  SyncError,
  type SyncErrorKind,
  type Connector,
  type ConnectorContext,
} from '@runlane/sync-sdk';
import type { AppContext } from '../../context.ts';
import { defaultDirection, deriveMapping, hashValue } from './mapping.ts';
import { backfillOrigins } from './origin.ts';
import type { EngineDeps, ExternalColumn } from './types.ts';

const MAX_PAGES = 1000;
/** A board counts as renamed with at least this many and this share of the same elements. */
const MOVE_MIN_ITEMS = 3;
const MOVE_MIN_SHARE = 0.8;
const MOVE_MAX_CANDIDATES = 50;
const MOVE_MAX_PAGES = 100;

type Board = { boardId: string; name: string; columns?: ExternalColumn[] | undefined };

export interface DiscoverEnv {
  ctx: AppContext;
  now: () => Date;
  signal: AbortSignal;
  heartbeat: () => void;
  profileFor?: EngineDeps['profileFor'];
}

export interface DiscoverResult {
  counts: Record<string, number>;
  truncated: boolean;
}

export async function discoverBoards(
  env: DiscoverEnv,
  source: SyncSourceRow,
  connector: Connector,
  connectorContext: ConnectorContext,
): Promise<DiscoverResult> {
  const counts: Record<string, number> = {};
  const bump = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);
  let truncated = false;
  let cursor: string | null = null;
  const seen = new Set<string>();
  // Registered only when the whole list is known: a renamed board must not become a second project.
  const boards: Board[] = [];

  for (let pageNo = 0; pageNo < MAX_PAGES; pageNo += 1) {
    if (env.signal.aborted) throw new SyncError('transient', 'Run was aborted.');
    const raw = await connector.listBoards({ cursor }, connectorContext);
    const parsed = boardPageSchema.safeParse(raw);
    if (!parsed.success)
      throw new SyncError('permanent', 'The connector returned an invalid page.');
    const page = parsed.data;
    if (page.truncated) truncated = true;
    for (const board of page.boards) {
      bump('seen');
      boards.push(board);
    }
    env.heartbeat();
    cursor = page.nextCursor;
    if (cursor === null) break;
    if (seen.has(cursor)) throw new SyncError('permanent', 'The connector repeated a cursor.');
    seen.add(cursor);
  }
  const { moved, held } = truncated
    ? { moved: new Set<string>(), held: new Set<string>() }
    : await moveRenamed(env, source, boards, connector, connectorContext);
  for (const board of boards) {
    if (moved.has(board.boardId)) {
      bump('moved');
      continue;
    }
    // Possibly the renamed one: no project before it could be read.
    if (held.has(board.boardId)) {
      bump('held');
      continue;
    }
    const outcome = registerBoard(env, source, board, connector.describe().capabilities);
    if (outcome === 'new') bump('discovered');
    if (outcome === 'linked') bump('auto_created');
  }
  // A board list that was cut off is never presented as complete (the source shows the code).
  if (truncated) bump('truncated');
  return { counts, truncated };
}

/**
 * A linked board that is gone and a new one with the same elements (IDs and titles) are one renamed board: the
 * links move over. Nothing moves if two boards would fit. `held` are new boards that must wait: they could not be
 * read (or were too many to read at once) and might be a renamed one.
 */
async function moveRenamed(
  env: DiscoverEnv,
  source: SyncSourceRow,
  boards: Board[],
  connector: Connector,
  connectorContext: ConnectorContext,
): Promise<{ moved: Set<string>; held: Set<string> }> {
  const { repos } = env.ctx;
  const listed = new Set(boards.map((b) => b.boardId));
  const known = repos.syncBoards.listBySource(source.id);
  const gone = known.filter(
    (b) => !listed.has(b.external_board_id) && repos.syncLinks.listByBoard(b.id).length > 0,
  );
  const knownIds = new Set(known.map((b) => b.external_board_id));
  const fresh = gone.length > 0 ? boards.filter((b) => !knownIds.has(b.boardId)) : [];
  const moved = new Set<string>();
  const held = new Set(fresh.slice(MOVE_MAX_CANDIDATES).map((b) => b.boardId));
  if (fresh.length === 0) return { moved, held };

  const contents: { board: Board; items: Map<string, Record<string, unknown>> }[] = [];
  for (const board of fresh.slice(0, MOVE_MAX_CANDIDATES)) {
    const items = await itemsOfBoard(env, connector, connectorContext, board.boardId);
    if (items === 'unreadable') held.add(board.boardId);
    else if (items !== 'missing') contents.push({ board, items });
    env.heartbeat();
  }

  const fits = gone.map((old) => {
    const elements = new Map<string, { item: SyncItemRow; title: string }>();
    for (const link of repos.syncLinks.listByBoard(old.id)) {
      const title =
        link.mapping.fields.find((f) => 'field' in f.target && f.target.field === 'title')
          ?.external ?? 'title';
      for (const item of repos.syncItems.listByLink(link.id))
        elements.set(item.external_id, { item, title });
    }
    const matches = contents.filter(({ items }) => {
      let same = 0;
      for (const [externalId, { item, title }] of elements) {
        const value = items.get(externalId)?.[title];
        if (typeof value !== 'string') continue;
        const card = item.card_id ? repos.cards.get(item.card_id) : undefined;
        if (item.base_hashes['e:title'] === hashValue(value) || card?.title === value) same += 1;
      }
      const size = Math.max(elements.size, items.size);
      // A small board has to be identical; an empty one says nothing.
      return (
        size > 0 && (same === size || (same >= MOVE_MIN_ITEMS && same >= size * MOVE_MIN_SHARE))
      );
    });
    return { old, matches };
  });

  for (const { old, matches } of fits) {
    if (matches.length !== 1) continue;
    const { board } = matches[0]!;
    // Two vanished boards that fit the same new one: nobody can tell which it was.
    if (fits.filter((f) => f.matches.some((m) => m.board === board)).length !== 1) continue;
    moveLinks(env, source, old, board);
    moved.add(board.boardId);
  }
  // Cards that just lost their origin key get the one of the new board.
  if (moved.size > 0) backfillOrigins(env.ctx);
  return { moved, held };
}

/**
 * Every item of a board by external ID. `missing`: the source says there is no such board. `unreadable`: anything
 * else that concerns this board only. Errors that concern the whole source are thrown.
 */
async function itemsOfBoard(
  env: DiscoverEnv,
  connector: Connector,
  connectorContext: ConnectorContext,
  boardId: string,
): Promise<Map<string, Record<string, unknown>> | 'missing' | 'unreadable'> {
  const items = new Map<string, Record<string, unknown>>();
  let cursor: string | null = null;
  try {
    for (let pageNo = 0; pageNo < MOVE_MAX_PAGES; pageNo += 1) {
      if (env.signal.aborted) throw new SyncError('transient', 'Run was aborted.');
      const raw = await connector.pull({ boardId, cursor, since: null }, connectorContext);
      const parsed = pullPageSchema.safeParse(raw);
      if (!parsed.success) return 'unreadable';
      for (const item of parsed.data.items)
        if (!item.deleted) items.set(item.externalId, item.fields);
      cursor = parsed.data.nextCursor;
      if (cursor === null) return items;
    }
    return 'unreadable';
  } catch (error) {
    if (!isSyncError(error)) return 'unreadable';
    const whole: readonly SyncErrorKind[] = ['transient', 'rate_limited', 'unauthorized'];
    if (whole.includes(error.kind)) throw error;
    return error.kind === 'not_found' ? 'missing' : 'unreadable';
  }
}

function moveLinks(env: DiscoverEnv, source: SyncSourceRow, old: SyncBoardRow, board: Board): void {
  const now = env.now().toISOString();
  env.ctx.db.transaction((tx) => {
    const repos = createRepositories(tx);
    const { row } = repos.syncBoards.upsertDiscovered(
      source.id,
      { external_board_id: board.boardId, name: board.name },
      now,
      'linked',
    );
    for (const link of repos.syncLinks.listByBoard(old.id)) {
      repos.syncLinks.update(link.id, { board_id: row.id, next_run_at: now });
      for (const item of repos.syncItems.listByLink(link.id)) {
        const card = item.card_id ? repos.cards.get(item.card_id) : undefined;
        if (card?.external_ref?.provider !== 'sync') continue;
        const { origin: _origin, ...ref } = card.external_ref;
        repos.cards.update(card.id, {
          external_ref: { ...ref, board_id: row.id, external_board_id: board.boardId },
        });
      }
      repos.auditLog.create({
        actor: 'system',
        action: 'sync.board_moved',
        target: link.project_id,
        details: { source_id: source.id, board_id: row.id, previous_board_id: old.id },
      });
    }
    repos.syncBoards.delete(old.id);
  });
}

function registerBoard(
  env: DiscoverEnv,
  source: SyncSourceRow,
  board: Board,
  capabilities: readonly string[],
): 'known' | 'new' | 'linked' {
  const { ctx } = env;
  const now = env.now().toISOString();
  const state = source.new_boards === 'ignore' ? 'ignored' : 'proposed';

  // Board row, project and link are written together: no half-connected board after a crash.
  return ctx.db.transaction((tx) => {
    const repos = createRepositories(tx);
    const { row, created } = repos.syncBoards.upsertDiscovered(
      source.id,
      { external_board_id: board.boardId, name: board.name },
      now,
      state,
    );
    if (!created) return 'known';
    repos.auditLog.create({
      actor: 'system',
      action: 'sync.board_discovered',
      target: row.id,
      details: { source_id: source.id, behavior: source.new_boards },
    });
    if (source.new_boards !== 'auto_create') return 'new';
    const project = createProjectFor(repos, board.name, row);
    const columns = board.columns ?? [];
    const profile = env.profileFor ? env.profileFor(source, row, columns) : deriveMapping(columns);
    // Where all links of the source have the same direction, new boards follow it.
    const links = repos.syncLinks.listBySource(source.id);
    const shared = links.every((l) => l.direction === links[0]?.direction)
      ? links[0]?.direction
      : undefined;
    // Explicit rule: automatic connection never maps into trigger columns, whatever the profile says.
    repos.syncLinks.create({
      source_id: source.id,
      board_id: row.id,
      project_id: project.id,
      direction: shared ?? defaultDirection(capabilities, profile),
      mapping: { ...profile, allow_trigger_columns: false },
      conflict_rule: 'runlane_leads',
      status: 'active',
      next_run_at: now,
    });
    repos.syncBoards.setState(row.id, 'linked');
    repos.auditLog.create({
      actor: 'system',
      action: 'sync.link_created',
      target: project.id,
      details: { source_id: source.id, board_id: row.id, automatic: true },
    });
    ctx.events.publish({ type: 'project.created', project_id: project.id, data: { project } });
    return 'linked';
  });
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
  return /^[a-z]/.test(base) ? base : `board-${base}`.replace(/-+$/g, '');
}

function createProjectFor(
  repos: ReturnType<typeof createRepositories>,
  name: string,
  board: SyncBoardRow,
): Project {
  const base = slugify(name) || 'board';
  let slug = base;
  for (let n = 2; repos.projects.findBySlug(slug); n += 1) slug = `${base}-${n}`.slice(0, 40);
  const last = repos.projects.listSorted().at(-1);
  const project = repos.projects.create({
    slug,
    name: name.trim().slice(0, 100) || board.external_board_id.slice(0, 100),
    sort: sortKeyBetween(last?.sort ?? null, null),
  });
  let sort: string | null = null;
  for (const column of DEFAULT_COLUMNS) {
    sort = sortKeyBetween(sort, null);
    // Standard columns, but never with a trigger: nothing the sync imports can start a run.
    repos.columns.create({ ...column, trigger: null, project_id: project.id, sort });
  }
  return project;
}
