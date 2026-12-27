/**
 * Link between the old issue mirroring and the generic sync (SY-6, only with `RUNLANE_ISSUE_SYNC_ENGINE=1`).
 *
 * - `reconcileProject`: makes the links of a project follow `defaults.issue_sync` (`off` pauses, `import` and
 *   `two_way` create or move one link per linked GitHub repository).
 * - `migrateIssueSync`: once at start, takes over what the old service had stored (cards linked to issues, ETags,
 *   cursors, pauses) so that no card is created twice and nothing is mirrored back.
 * - `engineOwns`: the old service leaves a repository alone as soon as a `git-issues` link covers it.
 * - `isLinkHeld`: with the switch off the engine does not run a `git-issues` link of a repository the old service
 *   syncs (E-54). Exactly one path syncs a repository, in every state of the switch.
 * - `applyIssueSyncMode`: at start, hands over in either direction (on to off: the old service gets the state it
 *   needs; off to on: the links take over what the old service did meanwhile), idempotent.
 *
 * One source per connection and scope: `open` (import) or `all` (two-way, closed issues of known cards and comments).
 */
import type { SyncBoardRow, SyncLinkRow, SyncSourceRow } from '@runlane/db';
import type { Card, Column, Project, ProjectRepo, SyncMapping } from '@runlane/shared';
import { syncMappingSchema } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import {
  GIT_ISSUES_CONNECTOR,
  createGitIssuesFactory,
  defaultProviderFor,
  type ProviderFor,
  boardIdOf,
  encodePassCursor,
  repoStateKey,
  gitIssuesConfigSchema,
  type GitIssuesConfig,
  type GitIssuesStateStore,
  type RepoState,
} from './connectors/git-issues.ts';
import { hashValue, resolveStatusColumn } from './engine/mapping.ts';
import { appConnectionOf, appIdentity } from './credentials.ts';

export const MIGRATION_KEY = 'sync.migrated_issue_sync';
/** Set once per link when its old conflict rule was replaced; a later choice of a person stays. */
const ruleKey = (linkId: string) => `sync.issue_rule.${linkId}`;
/** Set while a person has paused the link: nothing but that person resumes it. */
export const userPauseKey = (linkId: string) => `sync.paused_by_user.${linkId}`;
/** Which path synced at the last start: `{ active: true }` = the engine, `{ active: false }` = the old service. */
export const ENGINE_ACTIVE_KEY = 'sync.issue_engine_active';
/** The old service polled every five minutes. */
export const ISSUE_SYNC_SCHEDULE = '*/5 * * * *';

type Mode = 'import' | 'two_way';
type Scope = 'open' | 'all';
const scopeOf = (mode: Mode): Scope => (mode === 'two_way' ? 'all' : 'open');

const ISSUE_PATH = /\/([^/]+)\/([^/]+)\/issues\/(\d+)$/;
const keyOf = (owner: string, name: string) => `${owner}/${name}`.toLowerCase();

/** Settings-backed state of the connector (ETag, cursor, known issues). */
export function settingsStateStore(ctx: Pick<AppContext, 'repos'>): GitIssuesStateStore {
  const settingKey = (key: string) => `sync.git_issues.state.${hashValue(key).slice(0, 32)}`;
  return {
    load: (key) =>
      (ctx.repos.settings.findByKey(settingKey(key))?.value as RepoState | undefined) ?? null,
    save: (key, state) => void ctx.repos.settings.setValue(settingKey(key), state),
  };
}

const providerOverrides = new WeakMap<object, ProviderFor>();

/** Tests: the provider the connector uses instead of a real host. */
export function setGitIssuesProvider(ctx: object, factory: ProviderFor | undefined): void {
  if (factory) providerOverrides.set(ctx, factory);
  else providerOverrides.delete(ctx);
}

/** The built-in connector of an app: state in the settings, provider replaceable in tests. */
export function gitIssuesFactoryFor(ctx: Pick<AppContext, 'repos'>) {
  return createGitIssuesFactory({
    store: settingsStateStore(ctx),
    providerFor: (config, token, fetcher) =>
      (providerOverrides.get(ctx) ?? defaultProviderFor)(config, token, fetcher),
  });
}

export function connectionIdOf(ctx: AppContext, repo: ProjectRepo): string | null {
  if (repo.connection_id) return repo.connection_id;
  const all = ctx.repos.connections.listByType('github');
  return all.length === 1 ? all[0]!.id : null;
}

/**
 * Repository and number an issue card stands for. With `linkId`, a card the engine created for that link counts as
 * well (it carries a `sync` reference, not a `github` one).
 */
export function linkedIssueOf(card: Card, linkId?: string): { key: string; number: number } | null {
  const ref = card.external_ref;
  if (linkId && ref?.provider === 'sync' && ref.type === GIT_ISSUES_CONNECTOR) {
    const board = ref['external_board_id'];
    return ref['link_id'] === linkId && typeof board === 'string' && /^\d+$/.test(ref.id)
      ? { key: board.toLowerCase(), number: Number(ref.id) }
      : null;
  }
  if (ref?.provider !== 'github' || ref.type !== 'issue') return null;
  const match = ISSUE_PATH.exec(ref.url ?? '');
  if (match) return { key: keyOf(match[1]!, match[2]!), number: Number(match[3]) };
  const [repo, number] = ref.id.split('#');
  return repo && number && Number.isInteger(Number(number))
    ? { key: repo.toLowerCase(), number: Number(number) }
    : null;
}

interface LinkInfo {
  link: SyncLinkRow;
  source: SyncSourceRow;
  board: SyncBoardRow;
}

/** `git-issues` links of a project with their source and board. */
export function issueLinksOf(ctx: AppContext, projectId: string): LinkInfo[] {
  const out: LinkInfo[] = [];
  for (const link of ctx.repos.syncLinks.listByProject(projectId)) {
    const source = ctx.repos.syncSources.get(link.source_id);
    const board = ctx.repos.syncBoards.get(link.board_id);
    if (source?.connector === GIT_ISSUES_CONNECTOR && board) out.push({ link, source, board });
  }
  return out;
}

/** The old service skips a repository that a link of the engine covers. */
export function engineOwns(
  ctx: AppContext,
  project: Project,
  repo: { owner: string; name: string },
): boolean {
  if (!ctx.config.issueSyncEngine) return false;
  const key = keyOf(repo.owner, repo.name);
  return issueLinksOf(ctx, project.id).some((l) => l.board.external_board_id.toLowerCase() === key);
}

/** Does the old service sync this repository right now (project mode on, repository in the project)? */
function legacyCovers(
  ctx: AppContext,
  link: SyncLinkRow,
  board: SyncBoardRow | undefined,
): boolean {
  const project = ctx.repos.projects.get(link.project_id);
  if (!project || project.archived || (project.defaults.issue_sync ?? 'off') === 'off')
    return false;
  const key = board?.external_board_id.toLowerCase();
  return ctx.repos.projectRepos
    .listByProject(project.id)
    .some((r) => r.provider === 'github' && keyOf(r.owner, r.name) === key);
}

/** Engine hook: a `git-issues` link is held while the switch is off and the old service covers its repository. */
export function isLinkHeld(ctx: AppContext) {
  return (link: SyncLinkRow, source: SyncSourceRow): boolean =>
    !ctx.config.issueSyncEngine &&
    source.connector === GIT_ISSUES_CONNECTOR &&
    legacyCovers(ctx, link, ctx.repos.syncBoards.get(link.board_id));
}

function mappingFor(columns: Column[], mode: Mode): SyncMapping {
  // Open issues go where the old service put them: ideas, else the to-do column.
  const open = columns.some((c) => c.role === 'backlog')
    ? 'backlog'
    : columns.some((c) => c.role === 'todo')
      ? 'todo'
      : 'backlog';
  // Every other open column gets its own status word (`open:<role>`): a pull never delivers it, a push of a card
  // in that column sends it, and the connector reads it as `open` (the old service called every column but done open).
  const others = [...new Set(columns.map((c) => c.role))].filter(
    (role) => role !== 'done' && role !== open,
  );
  return syncMappingSchema.parse({
    status_field: 'state',
    statuses: [
      { external: 'open', target: { role: open } },
      { external: 'closed', target: { role: 'done' } },
      ...others.map((role) => ({ external: `open:${role}`, target: { role } })),
    ],
    fields: [
      { external: 'title', target: { field: 'title' } },
      { external: 'body', target: { field: 'text' } },
      { external: 'labels', target: { field: 'labels' } },
    ],
    writable: mode === 'two_way' ? ['title', 'body', 'state'] : [],
    protected: [],
    allow_trigger_columns: false,
  });
}

function findSource(
  ctx: AppContext,
  connectionId: string,
  scope: Scope,
): SyncSourceRow | undefined {
  return ctx.repos.syncSources.listByConnector(GIT_ISSUES_CONNECTOR).find((s) => {
    const config = s.config as Partial<GitIssuesConfig>;
    return (
      s.connection_id === connectionId && config.provider === 'github' && config.scope === scope
    );
  });
}

function ensureSource(
  ctx: AppContext,
  connectionId: string,
  scope: Scope,
  repo: ProjectRepo,
): SyncSourceRow {
  const existing = findSource(ctx, connectionId, scope);
  const wanted = { owner: repo.owner, name: repo.name };
  if (existing) {
    const config = gitIssuesConfigSchema.parse(existing.config);
    const has = (config.repositories ?? []).some(
      (r) => keyOf(r.owner, r.name) === keyOf(repo.owner, repo.name),
    );
    if (has) return existing;
    const next = { ...config, repositories: [...(config.repositories ?? []), wanted] };
    return ctx.repos.syncSources.update(existing.id, { config: next })!;
  }
  const config: GitIssuesConfig = {
    provider: 'github',
    scope,
    comments: scope === 'all',
    repositories: [wanted],
  };
  return ctx.repos.syncSources.create({
    connector: GIT_ISSUES_CONNECTOR,
    name: scope === 'all' ? 'GitHub issues (two-way)' : 'GitHub issues (import)',
    config,
    connection_id: connectionId,
    schedule: ISSUE_SYNC_SCHEDULE,
    new_boards: 'ignore',
    status: 'active',
  });
}

function ensureBoard(
  ctx: AppContext,
  source: SyncSourceRow,
  repo: ProjectRepo,
  now: string,
): SyncBoardRow {
  const { row } = ctx.repos.syncBoards.upsertDiscovered(
    source.id,
    { external_board_id: boardIdOf(repo), name: boardIdOf(repo) },
    now,
    'linked',
  );
  return row.state === 'linked' ? row : ctx.repos.syncBoards.setState(row.id, 'linked')!;
}

export interface EnsureResult {
  link: SyncLinkRow;
  source: SyncSourceRow;
  board: SyncBoardRow;
  created: boolean;
}

/** The link of a project and repository for a mode: created, or moved to the source of the mode. */
export function ensureLink(
  ctx: AppContext,
  project: Project,
  repo: ProjectRepo,
  mode: Mode,
  now = new Date().toISOString(),
): EnsureResult | null {
  const connectionId = connectionIdOf(ctx, repo);
  if (!connectionId) return null;
  const scope = scopeOf(mode);
  const source = ensureSource(ctx, connectionId, scope, repo);
  const board = ensureBoard(ctx, source, repo, now);
  const columns = ctx.repos.columns.listByProject(project.id);
  const mapping = mappingFor(columns, mode);
  const key = keyOf(repo.owner, repo.name);
  const current = issueLinksOf(ctx, project.id).find(
    (l) => l.board.external_board_id.toLowerCase() === key,
  );
  if (current) {
    const patch = {
      source_id: source.id,
      board_id: board.id,
      direction: mode,
      mapping: { ...current.link.mapping, statuses: mapping.statuses, writable: mapping.writable },
      // A pause by a person stays; other pauses (issue sync off, switch-over) end here.
      status: ctx.repos.settings.findByKey(userPauseKey(current.link.id))
        ? ('paused' as const)
        : ('active' as const),
    };
    // Links made before "Runlane leads" became the rule are changed once.
    const oldRule =
      current.link.conflict_rule === 'latest_wins' &&
      !ctx.repos.settings.findByKey(ruleKey(current.link.id));
    if (oldRule) ctx.repos.settings.setValue(ruleKey(current.link.id), true);
    const moved =
      oldRule ||
      current.link.board_id !== board.id ||
      current.link.direction !== mode ||
      current.link.status !== patch.status ||
      JSON.stringify(current.link.mapping) !== JSON.stringify(patch.mapping);
    // Comments written while nothing was mirrored (off, or import only) are never published afterwards.
    if (
      mode === 'two_way' &&
      patch.status === 'active' &&
      (current.link.status !== 'active' || current.link.direction !== 'two_way')
    ) {
      holdLocalComments(ctx, current.link.id, now);
    }
    const updated = moved
      ? ctx.repos.syncLinks.update(current.link.id, {
          ...patch,
          ...(oldRule ? { conflict_rule: 'runlane_leads' as const } : {}),
        })!
      : current.link;
    // Switched to two-way (or changed what it writes): local differences go to the source now.
    if (moved && mode === 'two_way') ctx.sync?.engine.linkChanged(updated.id);
    return {
      link: updated,
      source,
      board,
      created: false,
    };
  }
  const link = ctx.repos.syncLinks.create({
    source_id: source.id,
    board_id: board.id,
    project_id: project.id,
    direction: mode,
    mapping,
    conflict_rule: 'runlane_leads',
    status: 'active',
  });
  ctx.repos.settings.setValue(ruleKey(link.id), true);
  ctx.repos.auditLog.create({
    actor: 'system',
    action: 'sync.link_created',
    target: project.id,
    details: { source_id: source.id, board_id: board.id, connector: GIT_ISSUES_CONNECTOR },
  });
  return { link, source, board, created: true };
}

/** Marks the comments of people that exist now as handled, so the push does not send them. */
function holdLocalComments(ctx: AppContext, linkId: string, now: string): void {
  const items = new Map(ctx.repos.syncItems.listByLink(linkId).map((i) => [i.id, i]));
  for (const entry of ctx.repos.syncItems.listUserComments(linkId)) {
    const item = items.get(entry.item_id);
    if (!item || item.base_hashes[`lc:${entry.comment_id}`] !== undefined || !item.card_id)
      continue;
    const latest = ctx.repos.syncItems.get(item.id) ?? item;
    ctx.repos.syncItems.upsert({
      link_id: linkId,
      external_id: item.external_id,
      base_hashes: { ...latest.base_hashes, [`lc:${entry.comment_id}`]: 'x' },
      now,
    });
  }
}

/** Makes the links of a project follow its `issue_sync` setting. Returns the links that exist afterwards. */
export function reconcileProject(ctx: AppContext, project: Project): SyncLinkRow[] {
  if (project.archived) return [];
  const mode = project.defaults.issue_sync ?? 'off';
  if (mode === 'off') {
    for (const { link } of issueLinksOf(ctx, project.id)) {
      if (link.status === 'active') ctx.repos.syncLinks.update(link.id, { status: 'paused' });
    }
    return [];
  }
  const links: SyncLinkRow[] = [];
  for (const repo of ctx.repos.projectRepos.listByProject(project.id)) {
    if (repo.provider !== 'github') continue;
    const result = ensureLink(ctx, project, repo, mode);
    if (!result) continue;
    links.push(result.link);
    // A card for one of its issues may exist already (imported by hand, or by the old service): never twice.
    const now = new Date().toISOString();
    const columns = ctx.repos.columns.listByProject(project.id);
    seedCards(ctx, repo, result.link, columns, allCards(ctx, project.id), now, false);
  }
  return links;
}

// --- migration ---------------------------------------------------------------------------------------------

interface LegacyCardState {
  issue: { title: string; body: string; state: 'open' | 'closed' };
  card: { title: string; body: string; done: boolean };
  remoteComments: number[];
  localComments?: string[];
}

interface LegacyRepoState {
  scope: Scope;
  since: string | null;
  etag: { since: string; value: string } | null;
  full_at: number | null;
  resume: {
    page: number;
    full: boolean;
    since: string | null;
    started_at: string;
    max_updated: string | null;
  } | null;
  backoff_until: string | null;
}

export interface MigrationResult {
  done: boolean;
  projects: number;
  links: number;
  items: number;
  skipped: number;
}

const cardTitleOf = (title: string, number: number) =>
  title.trim().slice(0, 300) || `Issue #${number}`;

export interface MigrationDeps {
  store: GitIssuesStateStore;
  now?: () => Date;
}

/**
 * Idempotent: runs once (marker in the settings), later calls do nothing. With `refresh` (the switch was off and is
 * on again) it runs again: items of cards the old service kept up to date get its state as their base, cards it
 * created meanwhile get items; nothing is created twice.
 */
export function migrateIssueSync(
  ctx: AppContext,
  deps: MigrationDeps,
  options: { refresh?: boolean } = {},
): MigrationResult {
  const refresh = options.refresh === true;
  const result: MigrationResult = { done: false, projects: 0, links: 0, items: 0, skipped: 0 };
  if (!refresh && ctx.repos.settings.findByKey(MIGRATION_KEY)) return result;
  const now = (deps.now?.() ?? new Date()).toISOString();
  for (const project of ctx.repos.projects.list()) {
    const mode = project.defaults.issue_sync ?? 'off';
    if (project.archived || mode === 'off') continue;
    result.projects += 1;
    const columns = ctx.repos.columns.listByProject(project.id);
    const cards = [
      ...ctx.repos.cards.listByProject(project.id, { archived: false }),
      ...ctx.repos.cards.listByProject(project.id, { archived: true }),
    ];
    for (const repo of ctx.repos.projectRepos.listByProject(project.id)) {
      if (repo.provider !== 'github') continue;
      const ensured = ensureLink(ctx, project, repo, mode, now);
      if (!ensured) {
        result.skipped += 1;
        continue;
      }
      if (ensured.created) result.links += 1;
      result.items += seedLink(
        ctx,
        deps.store,
        project,
        repo,
        mode,
        ensured,
        columns,
        cards,
        now,
        refresh,
      );
    }
  }
  ctx.repos.settings.setValue(MIGRATION_KEY, { at: now });
  ctx.repos.auditLog.create({
    actor: 'system',
    action: 'sync.migrated_issue_sync',
    target: 'instance',
    details: {
      projects: result.projects,
      links: result.links,
      items: result.items,
      skipped: result.skipped,
    },
  });
  result.done = true;
  return result;
}

/**
 * Items for the cards of a link's repository that have none yet (with `refresh`: also for those the old service
 * worked on), with the old service's state as their base. Returns the issue numbers of the seeded cards.
 */
function seedCards(
  ctx: AppContext,
  repo: ProjectRepo,
  link: SyncLinkRow,
  columns: Column[],
  cards: Card[],
  now: string,
  refresh: boolean,
): number[] {
  const key = keyOf(repo.owner, repo.name);
  const done = columns.find((c) => c.role === 'done');
  const columnOf = (state: 'open' | 'closed') =>
    resolveStatusColumn(columns, link.mapping, state)?.column ??
    (state === 'closed' ? done : undefined);
  const isDone = (card: Card) => columns.find((c) => c.id === card.column_id)?.role === 'done';

  const known: number[] = [];
  for (const card of cards) {
    const issue = linkedIssueOf(card, link.id);
    if (!issue || issue.key !== key) continue;
    const external_id = String(issue.number);
    const knownItem = ctx.repos.syncItems.findByExternal(link.id, external_id);
    const legacy = ctx.repos.settings.findByKey(`issue_sync.${card.id}`)?.value as
      LegacyCardState | undefined;
    // A known item stays as it is, except after a stretch where the old service worked on it.
    if (knownItem && !(refresh && legacy)) continue;
    const hashes: Record<string, string> = {};
    const iss = legacy?.issue ?? {
      title: card.title,
      body: card.body,
      state: isDone(card) ? 'closed' : 'open',
    };
    const loc = legacy?.card ?? { title: card.title, body: card.body, done: isDone(card) };
    hashes['e:title'] = hashValue(cardTitleOf(iss.title, issue.number));
    hashes['l:title'] = hashValue(loc.title);
    hashes['e:text'] = hashValue(iss.body);
    hashes['l:text'] = hashValue(loc.body);
    // Labels were only taken over at import; the card's own labels are the base on both sides.
    hashes['e:labels'] = hashes['l:labels'] = hashValue(card.labels);
    const extColumn = columnOf(iss.state);
    if (extColumn) {
      hashes['e:status'] = hashValue(extColumn.id);
      const doneNow = isDone(card);
      const localColumn =
        doneNow === loc.done ? card.column_id : loc.done ? done?.id : columnOf('open')?.id;
      hashes['l:status'] = hashValue(localColumn ?? card.column_id);
    }
    for (const id of legacy?.remoteComments ?? []) hashes[`c:${id}`] = '1';
    // Comments the old service handled (posted or read) are not sent or read a second time.
    for (const id of legacy?.localComments ?? []) hashes[`lc:${id}`] = 'x';
    ctx.repos.syncItems.upsert({
      link_id: link.id,
      external_id,
      card_id: card.id,
      // Unknown on purpose: the first run looks at each item once and finds nothing to change.
      external_version: null,
      local_version: card.updated_at,
      base_hashes: knownItem ? { ...knownItem.base_hashes, ...hashes } : hashes,
      now,
    });
    known.push(issue.number);
  }
  return known;
}

function seedLink(
  ctx: AppContext,
  store: GitIssuesStateStore,
  project: Project,
  repo: ProjectRepo,
  mode: Mode,
  { link, source, board }: EnsureResult,
  columns: Column[],
  cards: Card[],
  now: string,
  refresh: boolean,
): number {
  const known = seedCards(ctx, repo, link, columns, cards, now, refresh);

  // Stored state of the old service for this repository.
  const key = keyOf(repo.owner, repo.name);
  const legacyRepo = ctx.repos.settings.findByKey(`issue_sync.repo.${project.id}.${key}#0`)
    ?.value as LegacyRepoState | undefined;
  const state =
    legacyRepo && legacyRepo.scope === (mode === 'two_way' ? 'all' : 'open')
      ? legacyRepo
      : undefined;
  const patch: Partial<SyncLinkRow> = { next_run_at: now };
  if (state) {
    if (state.since) {
      // The engine hint is `last_run_at` minus five minutes; ours is never newer than the old cursor.
      patch.last_run_at = new Date(
        Math.min(Date.parse(now), Date.parse(state.since) + 5 * 60_000),
      ).toISOString();
    }
    if (state.resume) {
      patch.cursor = encodePassCursor({
        p: state.resume.page,
        o: 0,
        full: state.resume.full,
        since: state.resume.since,
        started: state.resume.started_at,
        mx: state.resume.max_updated,
        prev: state.since,
        n: 0,
        all: true,
      });
    }
    const until = Date.parse(state.backoff_until ?? '');
    if (until > Date.parse(now)) {
      patch.next_run_at = new Date(until).toISOString();
      patch.last_error_code = 'rate_limited';
    }
  }
  ctx.repos.syncLinks.update(link.id, patch);

  // The connector's own state (ETag, cursor, known issues) is keyed by connection; read the token once for the hash.
  if (source.connection_id) {
    let token: string | null;
    try {
      token = appConnectionOf(ctx, source)
        ? appIdentity(source.connection_id)
        : ctx.connections.getSecret(source.connection_id, {
            actor: 'system',
            purpose: 'sync.migrate',
          });
    } catch {
      token = null;
    }
    if (token) {
      const config = gitIssuesConfigSchema.parse(source.config);
      const stateKey = repoStateKey(config, board.external_board_id, token);
      const existing = store.load(stateKey);
      const merged = new Set([...(existing?.known ?? []), ...known]);
      store.save(stateKey, {
        since: existing?.since ?? state?.since ?? null,
        etag: existing?.etag ?? state?.etag ?? null,
        full_at: existing?.full_at ?? state?.full_at ?? null,
        known: [...merged],
      });
    }
  }
  return known.length;
}

/** Every card of a project, archived ones too. */
const allCards = (ctx: AppContext, projectId: string): Card[] => [
  ...ctx.repos.cards.listByProject(projectId, { archived: false }),
  ...ctx.repos.cards.listByProject(projectId, { archived: true }),
];

// --- switch on and off -------------------------------------------------------------------------------------

/** Marks a value whose base is unknown after a hand-over: it never equals a real value. */
const UNKNOWN_BASE = '\u0000';

/**
 * The switch went from on to off: the old service takes the repositories back. It needs, per card, the state it
 * would have kept itself. It is rebuilt from the item (base hashes): a field the card still holds as the engine last
 * saw it is "unchanged" on both sides; a field changed locally since is marked so that the old service settles it
 * (newer change wins, push or pull) instead of overwriting it. Comments the engine handled are not posted or read
 * again. Existing state of the old service is replaced, it is older than the engine's.
 */
export function handoverToLegacy(ctx: AppContext): number {
  let cardsDone = 0;
  const settings = ctx.repos.settings;
  for (const project of ctx.repos.projects.list()) {
    const columns = ctx.repos.columns.listByProject(project.id);
    const live = (project.defaults.issue_sync ?? 'off') === 'two_way';
    for (const { link, board } of issueLinksOf(ctx, project.id)) {
      for (const item of ctx.repos.syncItems.listByLink(link.id)) {
        const card = item.card_id ? ctx.repos.cards.get(item.card_id) : undefined;
        if (!card || card.archived) continue;
        const h = item.base_hashes;
        const unchanged = (field: string, value: unknown) =>
          h[`l:${field}`] === undefined || h[`l:${field}`] === hashValue(value);
        const done = columns.find((c) => c.id === card.column_id)?.role === 'done';
        const statusSame = unchanged('status', card.column_id);
        const field = (name: 'title' | 'text', value: string) =>
          unchanged(name, value)
            ? { card: value, issue: value }
            : { card: UNKNOWN_BASE, issue: UNKNOWN_BASE };
        const title = field('title', card.title);
        const body = field('text', card.body);
        const baseDone = statusSame ? done : !done;
        const userComments = ctx.repos.cardComments
          .listByCard(card.id)
          .filter((c) => c.author !== 'system' && h[`lc:${c.id}`] !== undefined)
          .map((c) => c.id);
        const remoteComments = Object.keys(h)
          .filter((k) => k.startsWith('c:'))
          .map((k) => Number(k.slice(2)))
          .filter((n) => Number.isInteger(n));
        settings.setValue(`issue_sync.${card.id}`, {
          issue: { title: title.issue, body: body.issue, state: baseDone ? 'closed' : 'open' },
          card: { title: title.card, body: body.card, done: baseDone },
          live,
          commentsAt: null,
          remoteComments,
          localComments: userComments,
        });
        cardsDone += 1;
      }
      // A full pass first: the old cursor of the old service is older than the engine's work.
      const key = `issue_sync.repo.${project.id}.${board.external_board_id.toLowerCase()}#0`;
      const repoState = settings.findByKey(key)?.value as Record<string, unknown> | undefined;
      if (repoState)
        settings.setValue(key, { ...repoState, full_at: null, resume: null, etag: null });
    }
  }
  return cardsDone;
}

/** Pauses (visibly: "waits for the switch-over") the links the old service syncs while the switch is off. */
function pauseHeldLinks(ctx: AppContext): number {
  let paused = 0;
  const held = isLinkHeld(ctx);
  for (const project of ctx.repos.projects.list()) {
    for (const { link, source } of issueLinksOf(ctx, project.id)) {
      if (link.status !== 'active' || !held(link, source)) continue;
      ctx.repos.syncLinks.update(link.id, { status: 'paused', last_error_code: 'awaiting_switch' });
      paused += 1;
    }
  }
  return paused;
}

export interface ModeResult {
  /** `engine` = the switch is on, `legacy` = off. */
  mode: 'engine' | 'legacy';
  handedOver: number;
  paused: number;
  migrated: MigrationResult | null;
}

/**
 * Called once at start (and by tests after flipping the switch). Remembers which path synced last (`ENGINE_ACTIVE_KEY`)
 * and hands over when it changes, so each repository is synced by exactly one path:
 * - on: first start migrates (marker), a start after "off" refreshes; the links follow `defaults.issue_sync`.
 * - off: after "on" the old service gets its state back; links it covers are paused and stay (status "waits for
 *   the switch-over"), nothing is deleted.
 */
export function applyIssueSyncMode(ctx: AppContext, deps: MigrationDeps): ModeResult {
  const settings = ctx.repos.settings;
  const stored = (settings.findByKey(ENGINE_ACTIVE_KEY)?.value as { active?: boolean } | undefined)
    ?.active;
  // Before this marker existed, a done migration meant "the engine was on".
  const wasEngine = stored ?? (settings.findByKey(MIGRATION_KEY) ? true : undefined);
  if (ctx.config.issueSyncEngine) {
    const migrated = migrateIssueSync(ctx, deps, { refresh: wasEngine === false });
    for (const project of ctx.repos.projects.list()) reconcileProject(ctx, project);
    settings.setValue(ENGINE_ACTIVE_KEY, { active: true });
    return { mode: 'engine', handedOver: 0, paused: 0, migrated };
  }
  const handedOver = wasEngine === true ? handoverToLegacy(ctx) : 0;
  const paused = pauseHeldLinks(ctx);
  if (wasEngine !== undefined) settings.setValue(ENGINE_ACTIVE_KEY, { active: false });
  return { mode: 'legacy', handedOver, paused, migrated: null };
}
