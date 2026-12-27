/**
 * Built-in sync connector `git-issues` (SY-6): issues of Git repositories (GitHub, Gitea, GitLab) as external
 * items. It is the former issue mirroring (`issues/service.ts`) behind the generic connector contract: the same
 * provider functions (ETag, `since`, pages, rate-limit pauses), but the engine does the card work.
 *
 * - One board per repository (`owner/name`). `listBoards` names the configured repositories; without a list it
 *   asks the provider for the repositories the connection can see.
 * - `pull`: issues (never pull requests) with their comments. A pass is continued through the cursor; nothing is
 *   cut silently. A rate limit becomes `rate_limited` with `retryAfterMs`.
 * - `probe`: per repository one conditional request (GitHub: a `304` costs nothing against the limit) with its own
 *   ETag and `since`; nothing that `pull` relies on is touched. Many repositories take turns, other hosts are asked
 *   at most once a minute.
 * - `push`: title, text and open/closed of an existing issue (and creating one); the engine only sends changes for
 *   `two_way` links.
 * - `verifyWebhook`: GitHub signature with the secret of the link; the delivery id is returned for the replay cache.
 *
 * Issue texts are foreign: no text of an issue or of a provider answer ever lands in an error message or a log.
 * Network access only through the provided fetcher (the providers get it as `fetcher`).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  createHostedProvider,
  parseGithubWebhook,
  ProviderError,
  verifyGithubSignature,
  type GitProvider,
  type IssueInfo,
  type RepoRef,
} from '@runlane/providers';
import {
  SyncError,
  scrubSecrets,
  type AddCommentInput,
  type BoardPage,
  type Change,
  type ChangeResult,
  type Connector,
  type ConnectorContext,
  type ConnectorDescription,
  type ConnectorFactory,
  type ExternalComment,
  type ExternalItem,
  type ProbeState,
  type PullInput,
  type PullPage,
  type PushInput,
  type WebhookRequest,
  type WebhookVerdict,
} from '@runlane/sync-sdk';

export const GIT_ISSUES_CONNECTOR = 'git-issues';

/** A full pass at least this often (cursor-free passes also notice what an incremental one cannot). */
export const FULL_PASS_MS = 24 * 60 * 60_000;
/** Overlap when the incremental cursor is set from the start of a full pass. */
const SINCE_MARGIN_MS = 60_000;
/** Pause if the host asks to wait without saying how long. */
const DEFAULT_RETRY_MS = 60_000;
/** Pages of 100 issues per `pull` call: 200 items are the limit of one connector page. */
const PAGES_PER_CALL = 2;
const PAGE_ITEMS = 200;
const LIST_PAGE = 100;
/** The provider lists at most this many repositories (20 pages of 100); a list that long may be cut. */
const REPO_LIST_CAP = 2000;
const MAX_KNOWN = 50_000;
/** Pages of one run before the pass is paused and continues at the next run (like the old service: 20 pages). */
const MAX_PASS_PAGES = 20;
/** The own cursor may be at most this much newer than the engine's `since` hint (it keeps one minute of overlap). */
const HINT_SLACK_MS = 4 * 60_000;
const MAX_BODY_BYTES = 60_000;
const MAX_IDEMPOTENT = 2000;
const TITLE_MAX = 300;
/** Repositories looked at per probe; with more, they take turns. */
const PROBE_REPOS = 20;
/** Hosts without conditional requests are asked about one repository at most this often. */
const PROBE_SLOW_MS = 60_000;
/** How long the probe keeps the repository list of a source without one. */
const PROBE_LIST_MS = 10 * 60_000;
/** How far the first probe of a repository looks back (also covers a clock that runs ahead of the host). */
const PROBE_MARGIN_MS = 5 * 60_000;

const NAME = /^[A-Za-z0-9_.-]+$/;
const OWNER = /^[A-Za-z0-9_./-]+$/;

const repoSchema = z.strictObject({
  owner: z
    .string()
    .min(1)
    .max(200)
    .regex(OWNER)
    .refine((v) => !v.split('/').some((p) => p === '' || p === '.' || p === '..')),
  name: z.string().min(1).max(100).regex(NAME),
});

export const gitIssuesConfigSchema = z
  .strictObject({
    provider: z.enum(['github', 'gitea', 'gitlab']).default('github'),
    /** Server address; required for Gitea and GitLab, fixed for GitHub. */
    base_url: z.url().max(300).optional(),
    /** Repositories to mirror, one board each. Without a list: every repository the connection can see. */
    repositories: z.array(repoSchema).max(500).optional(),
    /** `open`: only open issues (import). `all`: closed ones too, for linked cards (two-way). */
    scope: z.enum(['open', 'all']).default('open'),
    /** Read the comments of the issues (two-way). */
    comments: z.boolean().default(false),
  })
  .refine((c) => c.provider === 'github' || c.base_url !== undefined, {
    message: 'base_url is required',
    path: ['base_url'],
  });
export type GitIssuesConfig = z.infer<typeof gitIssuesConfigSchema>;

/** What the connector remembers per repository between runs (the engine keeps no connector state). */
export interface RepoState {
  /** Incremental cursor: issues changed since then. */
  since: string | null;
  /** ETag of the first page of the request with exactly this `since`. */
  etag: { since: string; value: string } | null;
  /** Start of the last completed full pass (ms). */
  full_at: number | null;
  /** Numbers of issues delivered while open; closed issues are only delivered if they are in here. */
  known: number[];
  /** A pass that was stopped at the page limit continues here (the next run). */
  resume?: PassCursor | null;
}

export interface GitIssuesStateStore {
  load(key: string): RepoState | null;
  save(key: string, state: RepoState): void;
}

export function memoryStateStore(): GitIssuesStateStore {
  const map = new Map<string, RepoState>();
  return {
    load: (key) => map.get(key) ?? null,
    save: (key, state) => void map.set(key, state),
  };
}

export type ProviderFor = (
  config: GitIssuesConfig,
  token: string,
  fetcher: typeof fetch,
) => GitProvider;

/**
 * Access of a GitHub App connection, handed over as `credentials.app` instead of a token: a short-lived token per
 * repository, and the repositories the app grants.
 */
export interface AppAccess {
  /** Stands for the connection where state is kept per credential. */
  identity: string;
  repositories(): RepoRef[];
  forRepo(repo: RepoRef, write: boolean): Promise<{ token: string; fetch: typeof fetch }>;
}

export interface GitIssuesDeps {
  providerFor?: ProviderFor;
  store?: GitIssuesStateStore;
}

export const defaultProviderFor: ProviderFor = (config, token, fetcher) =>
  createHostedProvider(config.provider, { token, baseUrl: config.base_url, fetcher });

const sha = (text: string, length: number) =>
  createHash('sha256').update(text).digest('hex').slice(0, length);

/** Key of the stored state of one repository for one connection (the token only enters as a hash). */
export function repoStateKey(config: GitIssuesConfig, boardId: string, token: string): string {
  return [
    config.provider,
    config.base_url ?? '',
    config.scope,
    boardId.toLowerCase(),
    sha(token, 16),
  ].join('|');
}

/** Board id of a repository. */
export const boardIdOf = (repo: RepoRef): string => `${repo.owner}/${repo.name}`;

function repoOfBoard(boardId: string): RepoRef {
  const slash = boardId.lastIndexOf('/');
  const owner = boardId.slice(0, slash);
  const name = boardId.slice(slash + 1);
  const parsed = repoSchema.safeParse({ owner, name });
  if (slash < 1 || !parsed.success) throw new SyncError('not_found', 'The board does not exist.');
  return parsed.data;
}

// --- cursor ----------------------------------------------------------------------------------------------

/** Position inside one pass; carries everything needed to continue it after an interruption. */
export interface PassCursor {
  /** Next page of the provider (hosts with `syncIssues`). */
  p: number;
  /** Offset into the list (hosts without `syncIssues`). */
  o: number;
  full: boolean;
  since: string | null;
  started: string;
  /** Newest `updated_at` seen in this pass so far. */
  mx: string | null;
  /** The incremental cursor before this pass (decides which issues need their comments read). */
  prev: string | null;
  /** Pages read in this run so far. */
  n: number;
  /** This pass also asks for closed issues (to report those of known cards). */
  all: boolean;
}

export function encodePassCursor(cursor: PassCursor): string {
  return Buffer.from(JSON.stringify({ v: 1, ...cursor })).toString('base64url');
}

export function decodePassCursor(text: string): PassCursor {
  try {
    const raw = JSON.parse(
      Buffer.from(text, 'base64url').toString('utf8'),
    ) as Partial<PassCursor> & {
      v?: number;
    };
    if (
      raw.v !== 1 ||
      !Number.isInteger(raw.p) ||
      !Number.isInteger(raw.o) ||
      typeof raw.started !== 'string'
    )
      throw new Error('shape');
    return {
      p: raw.p!,
      o: raw.o!,
      full: raw.full === true,
      since: typeof raw.since === 'string' ? raw.since : null,
      started: raw.started,
      mx: typeof raw.mx === 'string' ? raw.mx : null,
      prev: typeof raw.prev === 'string' ? raw.prev : null,
      n: Number.isInteger(raw.n) ? raw.n! : 0,
      all: raw.all === true,
    };
  } catch {
    throw new SyncError('permanent', 'The cursor is invalid.');
  }
}

// --- helpers ---------------------------------------------------------------------------------------------

function clip(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  return Buffer.from(text).subarray(0, maxBytes).toString('utf8').replace(/�$/, '');
}

const isoOrNow = (value: string | undefined, now: Date): string => {
  const ms = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? now.toISOString() : new Date(ms).toISOString();
};

const newer = (a: string | null, b: string | null): string | null =>
  !a ? b : !b ? a : Date.parse(b) > Date.parse(a) ? b : a;

const older = (a: string, b: string): string => (Date.parse(b) < Date.parse(a) ? b : a);

/** Time of the last change plus a hash of the content, so a change the host did not stamp is seen too. */
export function versionOf(issue: IssueInfo): string {
  const hash = sha(JSON.stringify([issue.title, issue.body, issue.state, issue.labels]), 12);
  return `${(issue.updated_at ?? '').slice(0, 480)}#${hash}`;
}

/** Fixed texts per class, with the HTTP status only: nothing of the provider's answer is passed on. */
function toSyncError(error: unknown, ctx: ConnectorContext): SyncError {
  if (error instanceof SyncError) return error;
  if (ctx.signal.aborted) return new SyncError('transient', 'The request was aborted.');
  if (error instanceof ProviderError) {
    const status = error.status ? ` (${error.status})` : '';
    switch (error.code) {
      case 'rate_limited':
        return new SyncError('rate_limited', `The host asks to wait${status}.`, {
          retryAfterMs: error.retry_after_ms ?? DEFAULT_RETRY_MS,
        });
      case 'unauthorized':
      case 'forbidden':
        return new SyncError('unauthorized', `The host refused the access${status}.`);
      case 'not_found':
        return new SyncError('not_found', `The host does not know the repository${status}.`);
      case 'network':
        return new SyncError('transient', 'The host is not reachable.');
      default:
        return new SyncError('permanent', `The host rejected the request${status}.`);
    }
  }
  return new SyncError('permanent', scrubSecrets('The request failed.', ctx.credentials));
}

/** Resolves with the call's result or rejects as soon as the signal aborts (providers take no signal). */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new SyncError('transient', 'The request was aborted.'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new SyncError('transient', 'The request was aborted.'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

const FIELDS: ConnectorDescription['fields'] = [
  { key: 'title', label: 'Title', type: 'string', writable: true },
  { key: 'body', label: 'Text', type: 'text', writable: true },
  { key: 'state', label: 'State (open or closed)', type: 'string', writable: true },
  { key: 'labels', label: 'Labels', type: 'string_list', writable: false },
  { key: 'url', label: 'Address', type: 'string', writable: false },
  { key: 'number', label: 'Number', type: 'number', writable: false },
];

/** Bounded memory of answers by idempotency key (replays inside this process return the same answer). */
class Remembered<T> {
  readonly #map = new Map<string, T>();
  get(key: string): T | undefined {
    return this.#map.get(key);
  }
  set(key: string, value: T): void {
    this.#map.set(key, value);
    if (this.#map.size > MAX_IDEMPOTENT) this.#map.delete(this.#map.keys().next().value!);
  }
}

// --- probe -----------------------------------------------------------------------------------------------

/** What the probe remembers about one repository (in memory only, never shared with `pull`). */
interface ProbeRepo {
  /** `updated_at` of the newest issue seen; the next request asks from here. */
  since: string;
  etag: string | null;
  state: string;
  /** Set once the state differed from the first one: only then the board is named in the answer. */
  changed: boolean;
  checkedAt: number;
}

/** What the probe remembers about one source. */
interface ProbeSource {
  repos: Map<string, ProbeRepo>;
  list: { boards: string[]; at: number } | null;
  /** Where the next round of a long repository list starts. */
  next: number;
}

const stateOf = (issues: IssueInfo[]): string =>
  issues.length === 0 ? '' : sha(JSON.stringify(issues.map((i) => [i.number, versionOf(i)])), 16);

// --- connector -------------------------------------------------------------------------------------------

export function createGitIssuesFactory(
  deps: GitIssuesDeps = {},
): ConnectorFactory<GitIssuesConfig> {
  const store = deps.store ?? memoryStateStore();
  const providerFor = deps.providerFor ?? defaultProviderFor;
  // Shared by all connectors of the factory: the engine makes a new connector for each run.
  const pushed = new Remembered<ChangeResult>();
  const commented = new Remembered<{ commentId: string }>();
  const probes = new Map<string, ProbeSource>();

  return {
    configSchema: gitIssuesConfigSchema,
    create(rawConfig: unknown): Connector {
      const parsed = gitIssuesConfigSchema.safeParse(rawConfig);
      if (!parsed.success) throw new SyncError('invalid_config', 'The configuration is invalid.');
      return createConnector(parsed.data, { store, providerFor, pushed, commented, probes });
    },
  };
}

interface Shared {
  store: GitIssuesStateStore;
  providerFor: ProviderFor;
  pushed: Remembered<ChangeResult>;
  commented: Remembered<{ commentId: string }>;
  probes: Map<string, ProbeSource>;
}

function createConnector(config: GitIssuesConfig, shared: Shared): Connector {
  const { store } = shared;
  /** Issue list of the current pass for hosts without `syncIssues` (one connector serves all pages of a run). */
  const memo = new Map<string, IssueInfo[]>();

  const appOf = (ctx: ConnectorContext) => ctx.credentials['app'] as AppAccess | undefined;

  /** Checks the credentials; `identity` is what state is kept under. */
  function enter(ctx: ConnectorContext): { identity: string } {
    if (ctx.signal.aborted) throw new SyncError('transient', 'The request was aborted.');
    const app = appOf(ctx);
    if (app) return { identity: app.identity };
    const token = ctx.credentials['token'];
    if (typeof token !== 'string' || token === '') {
      throw new SyncError('unauthorized', 'Credentials are missing.');
    }
    return { identity: token };
  }

  /** The provider for one repository; `write` asks an app for the right to change issues. */
  async function providerOf(
    ctx: ConnectorContext,
    repo: RepoRef | null,
    write = false,
  ): Promise<GitProvider> {
    const { identity } = enter(ctx);
    const app = appOf(ctx);
    const granted = app && repo ? await app.forRepo(repo, write) : null;
    const base = granted?.fetch ?? ctx.fetch;
    // The signal also reaches the HTTP request, so an abort stops the transfer, not only the wait.
    const fetcher: typeof fetch = (input, init) =>
      base(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, ctx.signal]) : ctx.signal,
      });
    try {
      return shared.providerFor(config, granted?.token ?? identity, fetcher);
    } catch (error) {
      throw toSyncError(error, ctx);
    }
  }

  async function guarded<T>(ctx: ConnectorContext, work: Promise<T>): Promise<T> {
    try {
      return await raceAbort(work, ctx.signal);
    } catch (error) {
      throw toSyncError(error, ctx);
    }
  }

  const describe = (): ConnectorDescription => ({
    name: GIT_ISSUES_CONNECTOR,
    version: '1.0.0',
    title: 'Git issues',
    capabilities: [
      'pull',
      'push',
      'comments',
      ...(config.provider === 'github' ? ['webhook' as const] : []),
    ],
    configJsonSchema: z.toJSONSchema(gitIssuesConfigSchema, { io: 'input' }) as Record<
      string,
      unknown
    >,
    fields: FIELDS.map((f) => ({ ...f })),
  });

  async function listBoards(
    input: { cursor: string | null },
    ctx: ConnectorContext,
  ): Promise<BoardPage> {
    enter(ctx);
    let repos: RepoRef[];
    let cut = false;
    const app = appOf(ctx);
    if (config.repositories) repos = config.repositories;
    else if (app) repos = app.repositories();
    else {
      const provider = await providerOf(ctx, null);
      const listed = await guarded(ctx, provider.listRepos());
      repos = listed;
      // The hosts cap their repository lists at a fixed number of pages without saying so.
      cut = listed.length >= REPO_LIST_CAP;
    }
    const sorted = repos
      .map((r) => boardIdOf(r))
      .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
    const offset = input.cursor === null ? 0 : Number(input.cursor);
    if (!Number.isInteger(offset) || offset < 0)
      throw new SyncError('permanent', 'The cursor is invalid.');
    const slice = sorted.slice(offset, offset + LIST_PAGE);
    const end = offset + slice.length;
    const more = end < sorted.length;
    const now = ctx.now().toISOString();
    return {
      boards: slice.map((boardId) => ({ boardId, name: boardId, updatedAt: now })),
      nextCursor: more ? String(end) : null,
      truncated: !more && cut,
    };
  }

  async function itemsOf(
    provider: GitProvider,
    repo: RepoRef,
    issues: IssueInfo[],
    pass: { prev: string | null },
    ctx: ConnectorContext,
  ): Promise<ExternalItem[]> {
    const items: ExternalItem[] = [];
    for (const issue of issues.toSorted((a, b) => a.number - b.number)) {
      const item: ExternalItem = {
        externalId: String(issue.number),
        version: versionOf(issue),
        updatedAt: isoOrNow(issue.updated_at, ctx.now()),
        fields: {
          title: issue.title.trim().slice(0, TITLE_MAX) || `Issue #${issue.number}`,
          body: clip(issue.body ?? '', MAX_BODY_BYTES),
          state: issue.state,
          labels: issue.labels.slice(0, 50).map((l) => l.slice(0, 100)),
          url: issue.url.slice(0, 2000),
          number: issue.number,
        },
      };
      // A new comment changes `updated_at`: issues that did not change since the last pass cost no request.
      const changed = pass.prev === null || (issue.updated_at ?? '') >= pass.prev;
      if (config.comments && provider.listIssueComments && changed) {
        const list = await guarded(ctx, provider.listIssueComments(repo, issue.number));
        item.comments = list.slice(0, 100).map((c): ExternalComment => ({
          externalId: String(c.id),
          author: c.author ? c.author.slice(0, 200) : null,
          body: clip(c.body ?? '', MAX_BODY_BYTES) || '(empty)',
          createdAt: isoOrNow(c.created_at, ctx.now()),
        }));
      }
      items.push(item);
    }
    return items;
  }

  /** Closed issues only count if they were delivered while open (a closed issue alone never creates a card). */
  function visible(issues: IssueInfo[], state: RepoState): IssueInfo[] {
    const known = new Set(state.known);
    const out: IssueInfo[] = [];
    for (const issue of issues) {
      if (issue.state === 'open') {
        if (known.size < MAX_KNOWN) {
          known.add(issue.number);
          out.push(issue);
        } else if (known.has(issue.number)) out.push(issue);
      } else if (known.has(issue.number)) out.push(issue);
    }
    state.known = [...known];
    return out;
  }

  async function pull(input: PullInput, ctx: ConnectorContext): Promise<PullPage> {
    const { identity } = enter(ctx);
    const repo = repoOfBoard(input.boardId);
    const provider = await providerOf(ctx, repo);
    const key = repoStateKey(config, input.boardId, identity);
    const state: RepoState = structuredClone(
      store.load(key) ?? { since: null, etag: null, full_at: null, known: [] },
    );
    const nowMs = ctx.now().getTime();

    let cursor: PassCursor;
    if (input.cursor !== null) cursor = decodePassCursor(input.cursor);
    else if (state.resume) cursor = { ...state.resume, n: 0 };
    else {
      // The own cursor (it keeps the ETag useful), but never more than a few minutes newer than the engine's hint.
      const full =
        input.since === null ||
        state.since === null ||
        state.full_at === null ||
        nowMs - state.full_at >= FULL_PASS_MS;
      cursor = {
        p: 1,
        o: 0,
        full,
        since: full
          ? null
          : older(state.since!, new Date(Date.parse(input.since!) + HINT_SLACK_MS).toISOString()),
        started: new Date(nowMs).toISOString(),
        mx: null,
        prev: state.since,
        n: 0,
        // With nothing known yet a full pass has no closed issue to report.
        all: config.scope === 'all' || !full || state.known.length > 0,
      };
    }

    const wanted = config.scope === 'all' || cursor.all ? 'all' : 'open';
    if (!provider.syncIssues) {
      // Hosts without incremental reads: the whole list, served in pages from one reading.
      const listKey = `${key}|${cursor.started}`;
      let list = memo.get(listKey);
      if (!list || cursor.o === 0) {
        list = await guarded(ctx, provider.listIssues(repo, { state: wanted }));
        memo.clear();
        memo.set(listKey, list);
      }
      const sorted = list.toSorted((a, b) => a.number - b.number);
      const slice = sorted.slice(cursor.o, cursor.o + PAGE_ITEMS);
      const end = cursor.o + slice.length;
      const more = end < sorted.length;
      const items = await itemsOf(provider, repo, visible(slice, state), cursor, ctx);
      store.save(key, state);
      if (more) {
        return { items, nextCursor: encodePassCursor({ ...cursor, o: end }), truncated: false };
      }
      return { items, nextCursor: null, truncated: false };
    }

    const etag =
      cursor.p === 1 && cursor.since && state.etag?.since === cursor.since
        ? state.etag.value
        : null;
    const page = await guarded(
      ctx,
      provider.syncIssues(repo, {
        state: wanted,
        ...(cursor.since ? { since: cursor.since } : {}),
        ...(cursor.p > 1 ? { page: cursor.p } : {}),
        ...(etag ? { etag } : {}),
        maxPages: PAGES_PER_CALL,
      }),
    );
    if (page.notModified) {
      state.resume = null;
      store.save(key, state);
      return { items: [], nextCursor: null, truncated: false };
    }
    const mx = page.issues.reduce<string | null>(
      (acc, i) => newer(acc, i.updated_at ?? null),
      cursor.mx,
    );
    const items = await itemsOf(provider, repo, visible(page.issues, state), cursor, ctx);
    if (page.truncated && page.nextPage !== null) {
      const next = { ...cursor, p: page.nextPage, mx, n: cursor.n + (page.nextPage - cursor.p) };
      if (next.n >= MAX_PASS_PAGES) {
        // Enough for one run: the pass is reported as cut and continues at the next run, where it stopped.
        state.resume = { ...next, n: 0 };
        store.save(key, state);
        return { items, nextCursor: null, truncated: true };
      }
      store.save(key, state);
      return { items, nextCursor: encodePassCursor(next), truncated: false };
    }
    state.resume = null;
    if (cursor.full) {
      state.since = new Date(Date.parse(cursor.started) - SINCE_MARGIN_MS).toISOString();
      state.full_at = Date.parse(cursor.started);
      state.etag = null;
    } else {
      state.since = mx ?? state.since;
      // The ETag belongs to the request that was just made (first page, this `since`).
      state.etag =
        cursor.p === 1 && cursor.since && page.etag
          ? { since: cursor.since, value: page.etag }
          : state.etag;
    }
    store.save(key, state);
    return { items, nextCursor: null, truncated: false };
  }

  /** The issue as it is now, to compare with the version a change is based on. */
  async function currentIssue(
    provider: GitProvider,
    repo: RepoRef,
    number: number,
    baseVersion: string | null,
    ctx: ConnectorContext,
  ): Promise<IssueInfo | undefined> {
    if (provider.syncIssues && baseVersion && !Number.isNaN(Date.parse(baseVersion))) {
      let page = 1;
      for (;;) {
        const result = await guarded(
          ctx,
          provider.syncIssues(repo, { state: 'all', since: baseVersion, page, maxPages: 5 }),
        );
        const found = result.issues.find((i) => i.number === number);
        if (found) return found;
        if (!result.truncated || result.nextPage === null) return undefined;
        page = result.nextPage;
      }
    }
    const all = await guarded(ctx, provider.listIssues(repo, { state: 'all' }));
    return all.find((i) => i.number === number);
  }

  async function applyChange(
    provider: GitProvider,
    repo: RepoRef,
    change: Change,
    ctx: ConnectorContext,
  ): Promise<ChangeResult> {
    const key = change.idempotencyKey;
    const reject = (code: Extract<ChangeResult, { status: 'rejected' }>['code']): ChangeResult => ({
      status: 'rejected',
      idempotencyKey: key,
      code,
    });
    if (change.op === 'delete') return reject('not_supported');
    const writable = new Set(['title', 'body', 'state']);
    if (Object.keys(change.fields).some((f) => !writable.has(f)))
      return reject('field_not_writable');
    const title = change.fields['title'];
    const body = change.fields['body'];
    // `open:<role>` is how the mapping names an open issue that sits in another column; it means `open`.
    const rawState = change.fields['state'];
    const state =
      typeof rawState === 'string' && /^open:[a-z_]{1,20}$/.test(rawState) ? 'open' : rawState;
    if (
      (title !== undefined && (typeof title !== 'string' || title.trim() === '')) ||
      (body !== undefined && typeof body !== 'string') ||
      (state !== undefined && state !== 'open' && state !== 'closed')
    ) {
      return reject('invalid_value');
    }

    if (change.op === 'create') {
      const created = await guarded(
        ctx,
        provider.createIssue(repo, {
          title: typeof title === 'string' ? title.slice(0, TITLE_MAX) : '(untitled)',
          ...(typeof body === 'string' ? { body } : {}),
        }),
      );
      const issue =
        state === 'closed'
          ? await guarded(ctx, provider.updateIssue(repo, created.number, { state: 'closed' }))
          : created;
      return {
        status: 'applied',
        idempotencyKey: key,
        externalId: String(issue.number),
        version: versionOf(issue),
      };
    }

    const number = change.externalId === null ? Number.NaN : Number(change.externalId);
    if (!Number.isInteger(number)) return reject('not_found');
    const current = await currentIssue(provider, repo, number, change.baseVersion, ctx);
    if (!current) return reject('not_found');
    if (change.baseVersion !== null && versionOf(current) !== change.baseVersion) {
      return {
        status: 'conflict',
        idempotencyKey: key,
        code: 'version_mismatch',
        currentVersion: versionOf(current),
      };
    }
    const updated = await guarded(
      ctx,
      provider.updateIssue(repo, number, {
        ...(typeof title === 'string' ? { title: title.slice(0, TITLE_MAX) } : {}),
        ...(typeof body === 'string' ? { body } : {}),
        ...(state === 'open' || state === 'closed' ? { state } : {}),
      }),
    );
    return {
      status: 'applied',
      idempotencyKey: key,
      externalId: String(number),
      version: versionOf(updated),
    };
  }

  /** Looks at one repository; `previous` is what the last look found. */
  async function probeRepo(
    provider: GitProvider,
    repo: RepoRef,
    previous: ProbeRepo | undefined,
    ctx: ConnectorContext,
  ): Promise<ProbeRepo> {
    const nowMs = ctx.now().getTime();
    let since = previous?.since ?? new Date(nowMs - PROBE_MARGIN_MS).toISOString();
    let etag: string | null = null;
    let state: string;
    if (provider.syncIssues) {
      const page = await guarded(
        ctx,
        provider.syncIssues(repo, {
          // Closing an issue must be noticed for an import too.
          state: 'all',
          since,
          maxPages: PAGES_PER_CALL,
          ...(previous?.etag ? { etag: previous.etag } : {}),
        }),
      );
      if (page.notModified) return { ...previous!, checkedAt: nowMs };
      const newest = page.issues.reduce<string | null>(
        (acc, i) => newer(acc, i.updated_at ?? null),
        null,
      );
      if (page.truncated) {
        // Too much at once to follow: note that something happened and start again from now.
        since = new Date(nowMs - PROBE_MARGIN_MS).toISOString();
        state = `many:${since}`;
      } else {
        // Only the newest issues make the state: it stays the same when `since` moves up to them.
        state = stateOf(page.issues.filter((i) => i.updated_at === newest));
        if (newest && newest !== since) since = newest;
        else etag = page.etag ?? null;
        if (state === '') state = previous?.state ?? '';
      }
    } else {
      const issues = await guarded(ctx, provider.listIssues(repo, { state: config.scope }));
      state = stateOf(issues);
    }
    return {
      since,
      etag,
      state,
      changed: previous !== undefined && (previous.changed || state !== previous.state),
      checkedAt: nowMs,
    };
  }

  async function probe(ctx: ConnectorContext): Promise<ProbeState> {
    const { identity } = enter(ctx);
    const app = appOf(ctx);
    const key = repoStateKey(config, sha(JSON.stringify(config.repositories ?? []), 16), identity);
    let source = shared.probes.get(key);
    if (!source) shared.probes.set(key, (source = { repos: new Map(), list: null, next: 0 }));
    const nowMs = ctx.now().getTime();
    let boards: string[];
    if (config.repositories) boards = config.repositories.map(boardIdOf);
    else if (app) boards = app.repositories().map(boardIdOf);
    else {
      const provider = await providerOf(ctx, null);
      if (!source.list || nowMs - source.list.at >= PROBE_LIST_MS) {
        const listed = await guarded(ctx, provider.listRepos());
        source.list = { boards: listed.map(boardIdOf), at: nowMs };
      }
      boards = source.list.boards;
    }
    const slow = config.provider === 'github' ? 0 : PROBE_SLOW_MS;
    let looked = 0;
    let at = source.next % Math.max(1, boards.length);
    for (let n = 0; n < boards.length && looked < PROBE_REPOS; n += 1) {
      const boardId = boards[at]!;
      at = (at + 1) % boards.length;
      const previous = source.repos.get(boardId);
      if (previous && nowMs - previous.checkedAt < slow) continue;
      looked += 1;
      try {
        const repo = repoOfBoard(boardId);
        const provider = await providerOf(ctx, repo);
        source.repos.set(boardId, await probeRepo(provider, repo, previous, ctx));
      } catch (error) {
        // A repository that is gone says nothing about the others; its own pull reports it.
        // The same for a repository the app no longer grants.
        const gone = app ? ['not_found', 'unauthorized'] : ['not_found'];
        if (!(error instanceof SyncError) || !gone.includes(error.kind)) throw error;
      }
    }
    source.next = at;
    const changed: Record<string, string> = {};
    for (const boardId of boards) {
      const seen = source.repos.get(boardId);
      if (seen?.changed) changed[boardId] = seen.state;
    }
    return { revision: sha(JSON.stringify(changed), 32), boards: changed };
  }

  const connector: Connector = {
    probe,
    describe,
    listBoards,
    pull,

    async push(input: PushInput, ctx: ConnectorContext): Promise<ChangeResult[]> {
      enter(ctx);
      const repo = repoOfBoard(input.boardId);
      const provider = await providerOf(ctx, repo, true);
      const results: ChangeResult[] = [];
      for (const change of input.changes) {
        const memoKey = `${input.boardId}|${change.idempotencyKey}`;
        const known = shared.pushed.get(memoKey);
        if (known) {
          results.push(known);
          continue;
        }
        const result = await applyChange(provider, repo, change, ctx);
        // Only what was applied is remembered: a conflict or a refusal may be asked again.
        if (result.status === 'applied') shared.pushed.set(memoKey, result);
        results.push(result);
      }
      return results;
    },

    async addComment(input: AddCommentInput, ctx: ConnectorContext) {
      enter(ctx);
      const repo = repoOfBoard(input.boardId);
      const provider = await providerOf(ctx, repo, true);
      const memoKey = `${input.boardId}|${input.externalId}|${input.idempotencyKey}`;
      const known = shared.commented.get(memoKey);
      if (known) return known;
      const number = Number(input.externalId);
      if (!Number.isInteger(number)) throw new SyncError('not_found', 'The issue does not exist.');
      const posted = await guarded(ctx, provider.commentIssue(repo, number, input.body));
      const result = { commentId: posted ? String(posted.id) : input.idempotencyKey.slice(0, 512) };
      shared.commented.set(memoKey, result);
      return result;
    },
  };

  if (config.provider === 'github') {
    connector.verifyWebhook = async (request: WebhookRequest): Promise<WebhookVerdict> => {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers))
        headers[name.toLowerCase()] = value;
      // Without the secret of the link nothing is genuine.
      if (
        !request.secret ||
        !verifyGithubSignature(request.secret, { headers, body: request.body })
      ) {
        return { valid: false };
      }
      const delivery = headers['x-github-delivery'];
      const events = parseGithubWebhook({ headers, body: request.body }).filter(
        (e) => e.type === 'issues',
      );
      return {
        valid: true,
        ...(delivery && delivery.length <= 100 ? { deliveryId: delivery } : {}),
        // Only issue deliveries name boards; everything else (ping, pushes) changes nothing for this connector.
        boardIds: events.map((e) => boardIdOf(e.repo)),
      };
    };
  }

  return connector;
}
