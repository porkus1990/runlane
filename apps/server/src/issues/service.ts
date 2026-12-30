import { captureEvidence } from '../automation/source-evidence.ts';
/**
 * Issue mirroring (PLAN 10.3), per project `off` (default), `import` or `two_way`.
 *
 * - `import`: every open issue of the project's GitHub repositories becomes a card, once.
 * - `two_way`: additionally title, text, open/closed (= column with role `done`) and comments of
 *   linked cards are kept equal. Cards without an issue never become issues.
 *
 * Echoes: for each card the last seen values of both sides are stored separately; only a side that
 * differs from its own last value has changed. If both changed, the later change wins and the
 * history keeps both.
 *
 * Issue texts are untrusted. Nothing done here starts a run (`ISSUE_SYNC_ACTOR`), and imported
 * comments are stored as `system`, which keeps them out of agent prompts.
 */
import type { ErrLog } from '../log.ts';
import {
  createGithubProvider,
  ProviderError,
  type GitProvider,
  type IssueInfo,
  type IssueSyncPage,
  type RepoRef,
} from '@runlane/providers';
import type { Actor, Card, CardUpdate, Column, Project, ProjectRepo } from '@runlane/shared';
import { createCard, moveCard, updateCard } from '../board/cards.ts';
import { addSystemComment } from '../board/system-comments.ts';
import { apiCard } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { revision } from '../flows/http.ts';
import {
  appSelection,
  githubAppProviderFetch,
  githubAppToken,
  isGithubApp,
} from '../git/github-app.ts';
import { TRIGGER_JOB } from '../runs/triggers.ts';
import { setSyncClock } from '../sync/clock.ts';
import { ISSUE_SYNC_ACTOR } from './actor.ts';

/** Sync state of a card, stored in the settings table (keeps it out of the card itself). */
const stateKey = (cardId: string) => `issue_sync.${cardId}`;

interface SyncState {
  issue: { title: string; body: string; state: IssueInfo['state'] };
  card: { title: string; body: string; done: boolean };
  /** False while the project is not two-way; comments written meanwhile are not published. */
  live: boolean;
  /** `updated_at` of the issue when its comments were read last. */
  commentsAt: string | null;
  remoteComments: number[];
  localComments: string[];
}

/**
 * Per repository and project, kept in the settings table. Lets a pass be incremental (`since`,
 * ETag), resumable after truncation and visible while the host asks us to wait.
 */
interface RepoSyncState {
  /** `open` for import, `all` for two-way; a change starts over with a full pass. */
  scope: 'open' | 'all';
  /** Incremental cursor: issues changed since then. */
  since: string | null;
  /** ETag of the first page of the request with exactly this `since` ('' = none). */
  etag: { since: string; value: string } | null;
  /** Start of the last completed full pass (ms). Deletions and moves are only seen by a full pass. */
  full_at: number | null;
  /** A pass that was cut at the page limit continues here. */
  resume: {
    page: number;
    full: boolean;
    since: string | null;
    started_at: string;
    max_updated: string | null;
    loaded: number;
  } | null;
  /** Set while the last pass was cut; `count` = items read so far. */
  truncated: { count: number; at: string } | null;
  /** The host asked us to wait until then (ISO). */
  backoff_until: string | null;
}

/** A full pass at least this often, so that deleted or moved issues are noticed. */
export const FULL_SYNC_MS = 24 * 60 * 60_000;
/** Overlap when the cursor is set from the start time of a full pass. */
const SINCE_MARGIN_MS = 60_000;
/** Pause if the host asks to wait without saying how long. */
const DEFAULT_BACKOFF_MS = 60_000;

const repoStateKey = (projectId: string, repo: RepoRef) =>
  `issue_sync.repo.${projectId}.${issueKey(repo.owner, repo.name, 0)}`;

const freshRepoState = (scope: RepoSyncState['scope']): RepoSyncState => ({
  scope,
  since: null,
  etag: null,
  full_at: null,
  resume: null,
  truncated: null,
  backoff_until: null,
});

export interface SyncFilter {
  projectId?: string;
  repo?: RepoRef;
}

export interface SyncResult {
  imported: number;
  /** German messages for the owner. */
  errors: string[];
  /** Repositories whose list was cut at the page limit; the next pass continues there. */
  truncated: { repo: string; count: number }[];
  /** Earliest end of a pause the host asked for (ISO), or `null`. */
  paused_until: string | null;
}

export interface SyncSummary {
  truncated: boolean;
  paused_until: string | null;
}

type ProviderFactory = (token: string) => GitProvider;
type Mode = 'off' | 'import' | 'two_way';

const TITLE_MAX = 300;
const ISSUE_PATH = /\/([^/]+)\/([^/]+)\/issues\/(\d+)$/;

const issueKey = (owner: string, name: string, number: number | string) =>
  `${owner}/${name}#${number}`.toLowerCase();

/** Repository and number of the issue a card stands for, however the link was created. */
function linkedIssue(card: Card): string | null {
  const ref = card.external_ref;
  // A card the sync engine created while the switch was on (E-54): same issue, other kind of reference.
  if (ref?.provider === 'sync' && ref.type === 'git-issues') {
    const board = ref['external_board_id'];
    return typeof board === 'string' && /^\d+$/.test(ref.id)
      ? `${board}#${ref.id}`.toLowerCase()
      : null;
  }
  if (ref?.provider !== 'github' || ref.type !== 'issue') return null;
  const match = ISSUE_PATH.exec(ref.url ?? '');
  return match ? issueKey(match[1]!, match[2]!, match[3]!) : ref.id.toLowerCase();
}

const cardTitle = (issue: IssueInfo) =>
  issue.title.trim().slice(0, TITLE_MAX) || `Issue #${issue.number}`;

export class IssueSyncService {
  #ctx: AppContext;
  #factory: ProviderFactory = (token) => createGithubProvider({ token });
  #queue: Promise<unknown> = Promise.resolve();
  /** Passes that are queued but have not started; further requests join them. */
  #waiting = new Map<string, Promise<SyncResult>>();
  /** Backoff per connection (also persisted per repository, so a restart keeps it). */
  #backoff = new Map<string, number>();
  #resumeTimer: NodeJS.Timeout | undefined;
  log: ErrLog = () => {};
  /**
   * With the sync engine (`RUNLANE_ISSUE_SYNC_ENGINE=1`, SY-6) a repository that a `git-issues` link covers belongs
   * to the engine: this service leaves it alone, so nothing is mirrored twice.
   */
  owns: (project: Project, repo: RepoRef) => boolean = () => false;
  /**
   * With the engine: the part of a pass that runs the `git-issues` links (set by `modules/sync-git-issues.ts`).
   * Its answer is merged into the result, so callers see one pass.
   */
  engineSync: ((filter: SyncFilter, now: number) => Promise<SyncResult>) | null = null;
  /** With the engine: summary of the links (cut lists, pauses). */
  engineSummary: ((now: number) => SyncSummary) | null = null;
  /** With the engine: the provider factory of tests also serves the connector. */
  onProviderFactory: ((factory: ProviderFactory) => void) | null = null;
  #now: () => number = () => Date.now();
  /** Injectable clock for tests (also the clock of the engine, so that pauses and passes line up). */
  get now(): () => number {
    return this.#now;
  }
  set now(clock: () => number) {
    this.#now = clock;
    setSyncClock(this.#ctx, clock);
  }

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
  }

  setProviderFactory(factory: ProviderFactory): void {
    this.#factory = factory;
    this.onProviderFactory?.(factory);
  }

  /** Passes run one after the other, so a card is never created or written twice at once. */
  sync(filter: SyncFilter = {}): Promise<SyncResult> {
    const key = JSON.stringify([filter.projectId, filter.repo?.owner, filter.repo?.name]);
    const waiting = this.#waiting.get(key);
    if (waiting) return waiting;
    const pass = this.#queue.then(() => {
      this.#waiting.delete(key);
      return this.#sync(filter);
    });
    this.#waiting.set(key, pass);
    this.#queue = pass.catch(() => {});
    return pass;
  }

  async #sync(filter: SyncFilter): Promise<SyncResult> {
    const result: SyncResult = { imported: 0, errors: [], truncated: [], paused_until: null };
    if (this.engineSync) {
      const fresh = await this.engineSync(filter, this.now());
      result.imported += fresh.imported;
      result.errors.push(...fresh.errors);
      result.truncated.push(...fresh.truncated);
      for (const until of [fresh.paused_until]) {
        if (until && (!result.paused_until || until < result.paused_until)) {
          result.paused_until = until;
        }
      }
    }
    // One provider (and one audit entry for the token) per connection and pass (D-54).
    const providers = new Map<string, GitProvider>();
    for (const project of this.#ctx.repos.projects.list()) {
      if (project.archived || (filter.projectId && project.id !== filter.projectId)) continue;
      const mode: Mode = project.defaults.issue_sync ?? 'off';
      if (mode !== 'two_way') this.#pause(project);
      if (mode === 'off') continue;
      for (const repo of this.#ctx.repos.projectRepos.listByProject(project.id)) {
        if (repo.provider !== 'github' || this.owns(project, repo)) continue;
        const wanted = filter.repo;
        if (wanted && issueKey(repo.owner, repo.name, 0) !== issueKey(wanted.owner, wanted.name, 0))
          continue;
        const connectionId = this.#connectionId(repo);
        const waitUntil = Math.max(
          connectionId ? (this.#backoff.get(connectionId) ?? 0) : 0,
          Date.parse(this.#loadRepo(project, repo)?.backoff_until ?? '') || 0,
        );
        // With the engine this service changes nothing: a repository without a link has no connection to use.
        if (this.#ctx.config.issueSyncEngine) {
          if (!connectionId)
            result.errors.push(`${repo.owner}/${repo.name}: Keine GitHub-Verbindung gewählt.`);
          continue;
        }
        if (waitUntil > this.now()) {
          this.#noteBackoff(result, waitUntil);
          continue;
        }
        try {
          const stamp = connectionId ? revision(this.#ctx, connectionId) : null;
          const provider = await this.#provider(providers, repo, mode);
          if (!provider) {
            result.errors.push(`${repo.owner}/${repo.name}: Keine GitHub-Verbindung gewählt.`);
            continue;
          }
          // An owner can disable mirroring, change the target or rotate a token
          // while a page or comment is in transit. Discard stale reads and never
          // use the old authority for another write.
          const check = () => {
            const live = this.#ctx.repos.projects.get(project.id);
            const target = this.#ctx.repos.projectRepos.get(repo.id);
            if (
              !live ||
              live.archived ||
              live.defaults.issue_sync !== mode ||
              !target ||
              target.project_id !== project.id ||
              target.provider !== 'github' ||
              target.owner !== repo.owner ||
              target.name !== repo.name ||
              this.owns(live, target) ||
              !connectionId ||
              this.#connectionId(target) !== connectionId ||
              this.#ctx.repos.connections.get(connectionId)?.status === 'error' ||
              revision(this.#ctx, connectionId) !== stamp
            )
              throw new AppError(
                409,
                'issues.source_changed',
                'Die Freigabe für den Issue-Abgleich hat sich geändert.',
              );
          };
          check();
          await this.#syncRepo(provider, project, repo, mode, result, check);
        } catch (error) {
          const message = this.#ctx.redactor.redact(
            `${repo.owner}/${repo.name}: ${(error as Error).message}`,
          );
          result.errors.push(message);
          this.log('Issue-Abgleich fehlgeschlagen', error);
          if (error instanceof ProviderError && error.code === 'rate_limited') {
            // Pause until the time the host named, then continue; other connections go on.
            const until = this.now() + (error.retry_after_ms ?? DEFAULT_BACKOFF_MS);
            if (connectionId) this.#backoff.set(connectionId, until);
            const state = this.#loadRepo(project, repo) ?? freshRepoState('all');
            this.#saveRepo(project, repo, {
              ...state,
              backoff_until: new Date(until).toISOString(),
            });
            this.#noteBackoff(result, until);
          }
        }
      }
    }
    return result;
  }

  #connectionId(repo: ProjectRepo): string | null {
    const all = repo.connection_id ? [] : this.#ctx.repos.connections.listByType('github');
    return repo.connection_id ?? (all.length === 1 ? all[0]!.id : null);
  }

  #noteBackoff(result: SyncResult, until: number): void {
    const iso = new Date(until).toISOString();
    if (!result.paused_until || iso < result.paused_until) result.paused_until = iso;
    this.#schedule(until);
  }

  /** Continues right after the pause instead of waiting for the next poll. */
  #schedule(until: number): void {
    clearTimeout(this.#resumeTimer);
    this.#resumeTimer = setTimeout(
      () => {
        this.sync().catch((error: Error) => this.log('Issue-Abgleich fehlgeschlagen', error));
      },
      Math.max(0, until - this.now()) + 250,
    );
    this.#resumeTimer.unref();
  }

  /** Stops the timer that resumes after a pause (shutdown). */
  close(): void {
    clearTimeout(this.#resumeTimer);
  }

  /** For the diagnostics: is a list cut, is a pause active. */
  summary(): SyncSummary {
    let truncated = false;
    let paused = 0;
    const now = this.now();
    for (const project of this.#ctx.repos.projects.list()) {
      if (project.archived || (project.defaults.issue_sync ?? 'off') === 'off') continue;
      for (const repo of this.#ctx.repos.projectRepos.listByProject(project.id)) {
        if (repo.provider !== 'github' || this.owns(project, repo)) continue;
        const state = this.#loadRepo(project, repo);
        if (state?.truncated) truncated = true;
        const until = Date.parse(state?.backoff_until ?? '') || 0;
        if (until > now) paused = paused ? Math.min(paused, until) : until;
      }
    }
    const own = { truncated, paused_until: paused ? new Date(paused).toISOString() : null };
    const engine = this.engineSummary?.(now);
    if (!engine) return own;
    return {
      truncated: own.truncated || engine.truncated,
      paused_until:
        [own.paused_until, engine.paused_until].filter((x) => x !== null).sort()[0] ?? null,
    };
  }

  #loadRepo(project: Project, repo: RepoRef): RepoSyncState | null {
    const row = this.#ctx.repos.settings.findByKey(repoStateKey(project.id, repo));
    return (row?.value as RepoSyncState | undefined) ?? null;
  }

  #saveRepo(project: Project, repo: RepoRef, state: RepoSyncState): void {
    this.#ctx.repos.settings.setValue(repoStateKey(project.id, repo), state);
  }

  /** A linked card of this repository has something the issue does not know yet. */
  #localChanges(project: Project, repo: ProjectRepo): boolean {
    const columns = this.#ctx.repos.columns.listByProject(project.id);
    const wanted = issueKey(repo.owner, repo.name, 0);
    for (const card of this.#ctx.repos.cards.search({ project_id: project.id })) {
      const key = linkedIssue(card);
      if (!key || card.archived || !key.startsWith(wanted.replace(/0$/, ''))) continue;
      const state = this.#load(card.id);
      if (!state?.live) return true;
      const done = columns.find((c) => c.id === card.column_id)?.role === 'done';
      if (card.title !== state.card.title || card.body !== state.card.body) return true;
      if (done !== state.card.done) return true;
      for (const comment of this.#ctx.repos.cardComments.listByCard(card.id)) {
        if (comment.author !== 'system' && !state.localComments.includes(comment.id)) return true;
      }
    }
    return false;
  }

  async #provider(
    cache: Map<string, GitProvider>,
    repo: ProjectRepo,
    mode: Mode,
  ): Promise<GitProvider | null> {
    const id = this.#connectionId(repo);
    if (!id) return null;
    if (isGithubApp(this.#ctx, id)) {
      const token = await githubAppToken(
        this.#ctx,
        id,
        repo,
        { actor: 'system', purpose: 'git.issues' },
        mode === 'two_way' ? 'issues' : 'read',
      );
      return createGithubProvider({ token, fetcher: githubAppProviderFetch(this.#ctx, id, repo) });
    }
    if (this.#ctx.repos.connections.get(id)?.type !== 'github') return null;
    const credential = revision(this.#ctx, id);
    let provider = cache.get(credential);
    if (!provider) {
      const token = this.#ctx.connections.getSecret(id, {
        actor: 'system',
        purpose: 'git.issues',
      });
      cache.set(credential, (provider = this.#factory(token)));
    }
    return provider;
  }

  async #syncRepo(
    provider: GitProvider,
    project: Project,
    repo: ProjectRepo,
    mode: 'import' | 'two_way',
    result: SyncResult,
    check: () => void,
  ): Promise<void> {
    const scope = mode === 'import' ? 'open' : 'all';
    let state = this.#loadRepo(project, repo);
    if (state?.scope !== scope) state = freshRepoState(scope);
    state = { ...state, backoff_until: null };
    const page = await this.#fetchIssues(provider, project, repo, mode, state);
    check();
    if (page.notModified) {
      this.#saveRepo(project, repo, state);
      return;
    }
    const { issues } = page;
    // Archived cards count too: their issue must not be imported again.
    const linked = new Map<string, string>();
    for (const card of this.#ctx.repos.cards.search({ project_id: project.id })) {
      const key = linkedIssue(card);
      if (key) linked.set(key, card.id);
    }
    // Overlapping pages can contain the same issue twice. Never treat a duplicate
    // as a new authority or replay the first copy into a later one.
    const seen = new Set<number>();
    // Oldest first, so that card numbers follow issue numbers.
    for (const issue of issues.toSorted((a, b) => a.number - b.number)) {
      if (seen.has(issue.number)) continue;
      seen.add(issue.number);
      const cardId = linked.get(issueKey(repo.owner, repo.name, issue.number));
      if (!cardId) {
        if (issue.state !== 'open') continue;
        const created = this.#import(project, repo, issue);
        if (!created) continue;
        result.imported++;
        if (mode === 'two_way') {
          await this.#comments(provider, repo, issue, created, check);
          check();
        }
      } else if (mode === 'two_way') {
        await this.#mirror(provider, project, repo, issue, cardId, check);
        check();
      }
    }
    // Saved only after the issues are processed: a failure repeats the same part next time.
    this.#saveRepo(project, repo, state);
    if (state.truncated) {
      result.truncated.push({ repo: `${repo.owner}/${repo.name}`, count: state.truncated.count });
    }
  }

  /**
   * Reads the next part of the issue list and moves `state` on: incremental if possible, a full
   * pass at least daily or while local changes wait, resuming a truncated pass where it stopped.
   */
  async #fetchIssues(
    provider: GitProvider,
    project: Project,
    repo: ProjectRepo,
    mode: 'import' | 'two_way',
    state: RepoSyncState,
  ): Promise<IssueSyncPage> {
    const options = { state: state.scope };
    const nowMs = this.now();
    if (!provider.syncIssues) {
      const issues = await provider.listIssues(repo, options);
      return {
        issues,
        notModified: false,
        etag: null,
        truncated: false,
        nextPage: null,
        loaded: issues.length,
      };
    }
    const resume = state.resume;
    const full =
      resume?.full ??
      (state.since === null ||
        state.full_at === null ||
        nowMs - state.full_at >= FULL_SYNC_MS ||
        (mode === 'two_way' && this.#localChanges(project, repo)));
    const since = full ? null : resume ? resume.since : state.since;
    const etag = !resume && since && state.etag?.since === since ? state.etag.value : null;
    const page = await provider.syncIssues(repo, {
      ...options,
      ...(since ? { since } : {}),
      ...(resume ? { page: resume.page } : {}),
      ...(etag ? { etag } : {}),
    });
    if (page.notModified) return page;

    const startedAt = resume?.started_at ?? new Date(nowMs).toISOString();
    const updated = page.issues.map((i) => i.updated_at ?? '').filter(Boolean);
    const maxUpdated = [resume?.max_updated ?? '', ...updated].reduce(
      (a, b) => (b > a ? b : a),
      '',
    );
    const loaded = (resume?.loaded ?? 0) + page.loaded;
    if (page.truncated && page.nextPage !== null) {
      state.resume = {
        page: page.nextPage,
        full,
        since,
        started_at: startedAt,
        max_updated: maxUpdated || null,
        loaded,
      };
      state.truncated = { count: loaded, at: new Date(nowMs).toISOString() };
      return page;
    }
    state.resume = null;
    state.truncated = null;
    if (full) {
      state.since = new Date(Date.parse(startedAt) - SINCE_MARGIN_MS).toISOString();
      state.full_at = Date.parse(startedAt);
      state.etag = null;
    } else {
      state.since = maxUpdated || state.since;
      // The ETag belongs to the request that was just made.
      state.etag = !resume && since && page.etag ? { since, value: page.etag } : state.etag;
    }
    return page;
  }

  /** Import one explicitly selected issue through the same link as the optional mirror. */
  importSelected(project: Project, repo: ProjectRepo, issue: IssueInfo, actor: Actor) {
    if (!repo.connection_id)
      throw new AppError(409, 'github-app.not_bound', 'Repository nicht verbunden.');
    appSelection(this.#ctx, repo.connection_id, repo);
    return this.#ctx.db.transaction(() => {
      const key = issueKey(repo.owner, repo.name, issue.number);
      const existing = this.#ctx.repos.cards
        .search({ project_id: project.id })
        .find((card) => linkedIssue(card) === key);
      if (existing) return { card: existing, created: false };
      const id = this.#import(project, repo, issue);
      if (!id) throw new AppError(409, 'github-app.no_columns', 'Das Projekt hat keine Spalten.');
      this.#ctx.repos.auditLog.create({
        actor,
        action: 'github-app.issue_imported',
        target: id,
        details: { repository_id: repo.id, issue: issue.number },
      });
      return { card: this.#ctx.repos.cards.get(id)!, created: true };
    });
  }

  #import(project: Project, repo: ProjectRepo, issue: IssueInfo): string | null {
    const columns = this.#ctx.repos.columns.listByProject(project.id);
    const column =
      openColumn(columns) ?? columns.find((c) => c.trigger?.on_enter !== 'start_run') ?? columns[0];
    if (!column) return null;
    const card = createCard(
      this.#ctx,
      project,
      { column_id: column.id, title: cardTitle(issue), body: issue.body, labels: issue.labels },
      ISSUE_SYNC_ACTOR,
      {
        provider: 'github',
        type: 'issue',
        id: `${repo.owner}/${repo.name}#${issue.number}`,
        url: issue.url,
      },
    );
    captureEvidence(this.#ctx, card);
    this.#save(card.id, {
      issue: { title: issue.title, body: issue.body, state: issue.state },
      card: { title: card.title, body: card.body, done: false },
      live: project.defaults.issue_sync === 'two_way',
      commentsAt: null,
      remoteComments: [],
      localComments: [],
    });
    return card.id;
  }

  async #mirror(
    provider: GitProvider,
    project: Project,
    repo: ProjectRepo,
    issue: IssueInfo,
    cardId: string,
    check: () => void,
  ): Promise<void> {
    const card = this.#ctx.repos.cards.get(cardId);
    if (!card || card.archived) return;
    const columns = this.#ctx.repos.columns.listByProject(project.id);
    const doneColumn = columns.find((c) => c.role === 'done');
    const isDone = (c: Card) => columns.find((col) => col.id === c.column_id)?.role === 'done';
    const local = { title: card.title, body: card.body, done: isDone(card) };

    let state = this.#load(card.id);
    if (!state?.live) {
      // Start of two-way mirroring: nothing existing is overwritten, old local comments stay here.
      const localComments = this.#ctx.repos.cardComments.listByCard(card.id).map((c) => c.id);
      state = state
        ? { ...state, live: true, localComments: [...state.localComments, ...localComments] }
        : {
            issue: { title: issue.title, body: issue.body, state: issue.state },
            card: local,
            live: true,
            commentsAt: null,
            remoteComments: [],
            localComments,
          };
      this.#save(card.id, state);
    }

    const push: { title?: string; body?: string; state?: IssueInfo['state'] } = {};
    const pull: CardUpdate = {};
    let pullDone: boolean | null = null;
    const remoteAt = Date.parse(issue.updated_at ?? '') || Date.now();
    const conflicts: { field: string; runlane: string; github: string; winner: string }[] = [];
    /** `true` if the local side wins. */
    const resolve = (field: string, runlane: string, github: string, localAt: number) => {
      const wins = localAt > remoteAt;
      conflicts.push({ field, runlane, github, winner: wins ? 'Runlane' : 'GitHub' });
      return wins;
    };

    for (const field of ['title', 'body'] as const) {
      const localChanged = local[field] !== state.card[field];
      const remoteChanged = issue[field] !== state.issue[field];
      if (localChanged && remoteChanged && local[field] === issue[field]) {
        state.card[field] = local[field];
        state.issue[field] = issue[field];
      } else if (
        localChanged &&
        (!remoteChanged || resolve(field, local[field], issue[field], this.#changedAt(card, field)))
      ) {
        push[field] = this.#ctx.redactor.redact(local[field]);
      } else if (remoteChanged) {
        pull[field] = field === 'title' ? cardTitle(issue) : issue.body;
      }
    }

    if (doneColumn) {
      const closed = issue.state === 'closed';
      const localChanged = local.done !== state.card.done;
      const remoteChanged = issue.state !== state.issue.state;
      const word = (done: boolean) => (done ? 'erledigt' : 'offen');
      if (localChanged && remoteChanged && local.done === closed) {
        state.card.done = local.done;
        state.issue.state = issue.state;
      } else if (
        localChanged &&
        (!remoteChanged ||
          resolve('state', word(local.done), word(closed), this.#changedAt(card, 'column')))
      ) {
        push.state = local.done ? 'closed' : 'open';
      } else if (remoteChanged) {
        pullDone = closed;
      }
    }

    // Push first: if it fails, nothing has changed here and the next pass tries again.
    if (Object.keys(push).length > 0) {
      check();
      const updated = await provider.updateIssue(repo, issue.number, push);
      check();
      for (const field of ['title', 'body'] as const) {
        if (push[field] === undefined) continue;
        state.issue[field] = updated[field];
        state.card[field] = local[field];
      }
      if (push.state) {
        state.issue.state = updated.state;
        state.card.done = local.done;
      }
    }

    // The card may have changed while we were waiting; then the next pass decides again.
    const current = this.#ctx.repos.cards.get(card.id);
    if (!current || current.archived) return;
    for (const field of ['title', 'body'] as const) {
      const value = pull[field];
      if (value === undefined) continue;
      if (current[field] !== local[field]) delete pull[field];
      else {
        state.card[field] = value;
        state.issue[field] = issue[field];
      }
    }
    if (Object.keys(pull).length > 0) {
      // A start that still waits for dependencies must not pick up foreign text by itself.
      this.#dropPendingStart(card.id);
      updateCard(this.#ctx, card.id, pull, ISSUE_SYNC_ACTOR);
    }
    if (pullDone !== null && isDone(current) === local.done) {
      const target = pullDone ? doneColumn : openColumn(columns);
      if (target && isDone(current) !== pullDone) {
        moveCard(this.#ctx, card.id, { column_id: target.id }, ISSUE_SYNC_ACTOR);
      }
      state.card.done = pullDone;
      state.issue.state = issue.state;
    }
    this.#save(card.id, state);
    for (const payload of conflicts) {
      this.#ctx.repos.cardEvents.create({
        card_id: card.id,
        type: 'issue_conflict',
        actor: ISSUE_SYNC_ACTOR,
        payload,
      });
    }
    if (conflicts.length > 0) this.#publish(project, this.#ctx.repos.cards.get(card.id)!);
    await this.#comments(provider, repo, issue, card.id, check);
  }

  async #comments(
    provider: GitProvider,
    repo: ProjectRepo,
    issue: IssueInfo,
    cardId: string,
    check: () => void,
  ): Promise<void> {
    const state = this.#load(cardId);
    if (!state || !provider.listIssueComments) return;
    // A new comment changes `updated_at`, so unchanged issues cost no request.
    if (!issue.updated_at || issue.updated_at !== state.commentsAt) {
      check();
      const comments = await provider.listIssueComments(repo, issue.number);
      check();
      for (const comment of comments) {
        if (state.remoteComments.includes(comment.id)) continue;
        const added = addSystemComment(
          this.#ctx,
          cardId,
          'issue.comment',
          { author: comment.author },
          { rest: comment.body },
        );
        state.remoteComments.push(comment.id);
        state.localComments.push(added.id);
        this.#save(cardId, state);
      }
      state.commentsAt = issue.updated_at ?? null;
      this.#save(cardId, state);
    }
    for (const comment of this.#ctx.repos.cardComments.listByCard(cardId)) {
      // `system` covers notices of the Runlane and what came from GitHub.
      if (comment.author === 'system' || state.localComments.includes(comment.id)) continue;
      const body = this.#ctx.redactor.redact(comment.body);
      check();
      const posted = await provider.commentIssue(repo, issue.number, body);
      if (posted) state.remoteComments.push(posted.id);
      state.localComments.push(comment.id);
      // Saved after each one, so that a failure never posts a comment twice.
      this.#save(cardId, state);
    }
  }

  /** When the card's field (or column) was changed last, from its history. */
  #changedAt(card: Card, field: 'title' | 'body' | 'column'): number {
    const event = this.#ctx.repos.cardEvents.listByCard(card.id).findLast((e) => {
      if (field === 'column') return e.type === 'moved';
      return e.type === 'updated' && (e.payload['fields'] as string[]).includes(field);
    });
    return Date.parse(event?.created_at ?? card.created_at);
  }

  #dropPendingStart(cardId: string): void {
    for (const job of this.#ctx.repos.jobs.listByType(TRIGGER_JOB)) {
      if (job.payload['card_id'] !== cardId) continue;
      this.#ctx.repos.jobs.delete(job.id);
      addSystemComment(this.#ctx, cardId, 'issue.start_withdrawn');
    }
  }

  #pause(project: Project): void {
    const cards = this.#ctx.repos.cards.search({ project_id: project.id });
    for (const card of cards) {
      if (!linkedIssue(card)) continue;
      const state = this.#load(card.id);
      if (state?.live) this.#save(card.id, { ...state, live: false });
    }
  }

  #load(cardId: string): SyncState | null {
    const row = this.#ctx.repos.settings.findByKey(stateKey(cardId));
    return (row?.value as SyncState | undefined) ?? null;
  }

  #save(cardId: string, state: SyncState): void {
    this.#ctx.repos.settings.setValue(stateKey(cardId), state);
  }

  #publish(project: Project, card: Card): void {
    this.#ctx.events.publish({
      type: 'card.updated',
      project_id: project.id,
      data: { card: apiCard(project, card), actor: ISSUE_SYNC_ACTOR },
    });
  }
}

/** Where open issues live: ideas, else the to-do column. */
const openColumn = (columns: Column[]) =>
  columns.find((c) => c.role === 'backlog') ?? columns.find((c) => c.role === 'todo');

const services = new WeakMap<AppContext, IssueSyncService>();

export function issueSyncService(ctx: AppContext): IssueSyncService {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = new IssueSyncService(ctx)));
  return service;
}
