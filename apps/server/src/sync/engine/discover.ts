/**
 * Board discovery of one source (SY-3a): `listBoards` page by page, `sync_boards` upsert, new boards handled by the
 * source's behavior: `propose` (default, only listed), `auto_create` (project with the standard columns, never with
 * a trigger, and a link with the profile's mapping), `ignore`. Audit `sync.board_discovered` carries ids only.
 */
import {
  createRepositories,
  sortKeyBetween,
  type SyncBoardRow,
  type SyncSourceRow,
} from '@runlane/db';
import { DEFAULT_COLUMNS, type Project } from '@runlane/shared';
import {
  boardPageSchema,
  SyncError,
  type Connector,
  type ConnectorContext,
} from '@runlane/sync-sdk';
import type { AppContext } from '../../context.ts';
import { defaultDirection, deriveMapping } from './mapping.ts';
import type { EngineDeps, ExternalColumn } from './types.ts';

const MAX_PAGES = 1000;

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
      const outcome = registerBoard(env, source, board, connector.describe().capabilities);
      if (outcome === 'new') bump('discovered');
      if (outcome === 'linked') bump('auto_created');
    }
    env.heartbeat();
    cursor = page.nextCursor;
    if (cursor === null) break;
    if (seen.has(cursor)) throw new SyncError('permanent', 'The connector repeated a cursor.');
    seen.add(cursor);
  }
  // A board list that was cut off is never presented as complete (the source shows the code).
  if (truncated) bump('truncated');
  return { counts, truncated };
}

function registerBoard(
  env: DiscoverEnv,
  source: SyncSourceRow,
  board: { boardId: string; name: string; columns?: ExternalColumn[] | undefined },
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
