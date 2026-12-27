/**
 * Connector `git-files` (SY-7): every file in a Git repository that matches a path pattern is one board; the cards
 * are read from the document by configured dot paths. With capability `push` one field of one card is patched in the
 * CURRENT file and committed (pull request branch by default, or directly on the configured branch, never forced).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  SyncError,
  scrubSecrets,
  type BoardPage,
  type Change,
  type ChangeResult,
  type Connector,
  type ConnectorContext,
  type ConnectorDescription,
  type ConnectorFactory,
  type ExternalItem,
  type Fields,
  type ProbeState,
  type PullPage,
} from '@runlane/sync-sdk';
import type { PrInfo } from '@runlane/providers';
import {
  DESCRIBE_CONFIG,
  gitFilesConfigSchema,
  gitFilesInputSchema,
  globToRegExp,
  staticPrefix,
  type GitFilesConfig,
} from './config.ts';
import {
  appendCard,
  appendColumn,
  boardColumns,
  boardName,
  cardFields,
  cardIdOf,
  cardVersion,
  columnForDerivedValue,
  findCard,
  getPath,
  parseDocument,
  patchCardField,
  readCards,
  readCardsLenient,
  removeCard,
  serializeDocument,
  setPath,
  type BoardDocument,
  type ParsedCard,
} from './document.ts';
import type {
  BranchTip,
  GitFilesRemote,
  GitFilesRemoteFactory,
  RemotePurpose,
  TreeFile,
} from './remote.ts';

/** Largest board file read (bigger files are refused, never cut). */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const BOARDS_PER_PAGE = 100;
const ITEMS_PER_PAGE = 200;

export const GIT_FILES_VERSION = '1.0.0';

const toIso = (value: Date): string => value.toISOString();

function guard(ctx: ConnectorContext): void {
  if (ctx.signal.aborted) throw new SyncError('transient', 'Request aborted.');
  if (typeof ctx.credentials['token'] !== 'string' || ctx.credentials['token'].length === 0)
    throw new SyncError('unauthorized', 'Credentials are missing.');
}

/** Every failure leaves the connector as a `SyncError` without credential values. */
async function guarded<T>(ctx: ConnectorContext, task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (error) {
    if (error instanceof SyncError) {
      throw new SyncError(error.kind, scrubSecrets(error.message, ctx.credentials), {
        retryAfterMs: error.retryAfterMs ?? 0,
      });
    }
    if (ctx.signal.aborted) throw new SyncError('transient', 'Request aborted.');
    throw new SyncError('transient', 'The repository could not be reached.');
  }
}

/** Maps a provider failure of the pull request call to a fixed error class. */
function providerFailure(error: unknown): SyncError {
  if (error instanceof SyncError) return error;
  const code = (error as { code?: string } | null)?.code;
  if (code === 'unauthorized' || code === 'forbidden')
    return new SyncError('unauthorized', 'The provider refused the credentials.');
  if (code === 'not_found') return new SyncError('not_found', 'The repository was not found.');
  if (code === 'rate_limited') {
    const wait = (error as { retry_after_ms?: number | null }).retry_after_ms ?? 0;
    return new SyncError('rate_limited', 'The provider is throttling requests.', {
      retryAfterMs: wait,
    });
  }
  if (code === 'rejected' || code === 'unsupported')
    return new SyncError('permanent', 'The provider refused the pull request.');
  return new SyncError('transient', 'The provider could not be reached.');
}

function parseCursor(cursor: string | null): { commit: string; offset: number } | null {
  if (cursor === null) return null;
  const match = /^([0-9a-f]{40,64}):(\d{1,9})$/.exec(cursor);
  if (!match) throw new SyncError('permanent', 'Cursor is invalid.');
  return { commit: match[1]!, offset: Number(match[2]) };
}

const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 8);

const PR_BRANCH_PREFIX = 'runlane/sync/';
/** How long the state of an open (or missing) pull request is believed before the host is asked again. */
const PR_CHECK_MS = 60_000;

/** What the last look at a pull request branch found. */
interface SeenBranch {
  head: string;
  state: PrInfo['state'] | null;
  at: number;
}
const seenBranches = new WeakMap<GitFilesRemoteFactory, Map<string, SeenBranch>>();

/** Branch of the pull request for one board file. */
export function pullRequestBranch(boardId: string): string {
  const slug = boardId
    .replace(/\.[^./]+$/, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${PR_BRANCH_PREFIX}${slug || 'board'}-${shortHash(boardId)}`;
}

/** Branches tried per board after rejected pull requests. */
const MAX_PR_BRANCHES = 20;

/** The n-th pull request branch of a board: a closed (rejected) one is never reused or overwritten. */
const nthBranch = (boardId: string, n: number) =>
  n === 1 ? pullRequestBranch(boardId) : `${pullRequestBranch(boardId)}-${n}`;

/**
 * Board states the connector itself produced: per source and file the present blob and the blobs it replaced by
 * its own writes. Kept per process; after a restart a probe starts from scratch anyway.
 */
type OwnWrites = Map<string, { blob: string; earlier: string[] }>;
const ownWrites = new WeakMap<GitFilesRemoteFactory, OwnWrites>();

/** Deterministic id of a card created by a change: the same idempotency key finds the card again. */
function createdCardId(key: string): string {
  return `rl-${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
}

function describeConnector(config: GitFilesConfig): ConnectorDescription {
  const protectedKeys = new Set(config.protected);
  const idPath = config.mapping.cardId;
  return {
    name: 'git-files',
    version: GIT_FILES_VERSION,
    title: 'Board files in a Git repository',
    capabilities: ['pull', 'push', 'delete'],
    configJsonSchema: z.toJSONSchema(gitFilesConfigSchema, { io: 'input' }) as Record<
      string,
      unknown
    >,
    fields: [
      ...Object.entries(config.mapping.fields).map(([key, path]) => ({
        key,
        label: key,
        type: 'string' as const,
        writable:
          !protectedKeys.has(key) &&
          path !== idPath &&
          (!config.allowWrite || config.allowWrite.includes(key)),
      })),
      ...Object.entries(config.mapping.derived).map(([key, rule]) => ({
        key,
        label: key,
        type: 'string' as const,
        writable:
          rule.kind === 'rules' &&
          rule.write !== undefined &&
          !protectedKeys.has(key) &&
          (!config.allowWrite || config.allowWrite.includes(key)),
      })),
    ],
  };
}

export interface GitFilesDeps {
  remote: GitFilesRemoteFactory;
}

export function createGitFilesConnector(deps: GitFilesDeps, rawConfig: unknown): Connector {
  const parsed = gitFilesInputSchema.safeParse(rawConfig);
  if (!parsed.success) throw new SyncError('invalid_config', 'Configuration is invalid.');
  const config = parsed.data;
  const matcher = globToRegExp(config.pathPattern);
  const prefix = staticPrefix(config.pathPattern);
  const protectedKeys = new Set(config.protected);

  const remoteFor = (ctx: ConnectorContext): GitFilesRemote => deps.remote(config, ctx.credentials);
  const own: OwnWrites = ownWrites.get(deps.remote) ?? new Map();
  ownWrites.set(deps.remote, own);
  const sourceKey = JSON.stringify(config);
  const ownKey = (path: string) => `${sourceKey}\n${path}`;

  async function tip(
    remote: GitFilesRemote,
    purpose: RemotePurpose,
    ctx: ConnectorContext,
    branch = config.branch,
  ) {
    const found = await remote.fetchBranch(branch, purpose, ctx.signal);
    if (!found) throw new SyncError('not_found', 'The branch does not exist.');
    return found;
  }

  async function matching(
    remote: GitFilesRemote,
    commit: string,
    ctx: ConnectorContext,
  ): Promise<TreeFile[]> {
    const files = await remote.listFiles(commit, prefix, ctx.signal);
    return files.filter((f) => matcher.test(f.path)).sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** Boards in the order of the optional list file (`boardOrder`); boards it does not name follow, by path. */
  async function ordered(
    remote: GitFilesRemote,
    files: TreeFile[],
    commit: string,
    ctx: ConnectorContext,
  ): Promise<TreeFile[]> {
    const order = config.boardOrder;
    if (!order) return files;
    try {
      const file = (await remote.listFiles(commit, order.path, ctx.signal)).find(
        (f) => f.path === order.path,
      );
      if (!file || file.size > MAX_FILE_BYTES) return files;
      const text = (await remote.readBlobs([file.blob], MAX_FILE_BYTES, ctx.signal)).get(file.blob);
      if (text === undefined) return files;
      const list = getPath(parseDocument(text).root, order.list);
      if (!Array.isArray(list)) return files;
      const keys: string[] = [];
      for (const entry of list) {
        const key = getPath(entry, order.key);
        if (typeof key === 'string') keys.push(key);
      }
      const rank = (f: TreeFile) => {
        const base = (f.path.split('/').at(-1) ?? '').replace(/\.[^.]+$/, '');
        const at = keys.indexOf(base);
        return at < 0 ? keys.length : at;
      };
      return [...files].sort((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : 1));
    } catch (error) {
      if (
        error instanceof SyncError &&
        (error.kind === 'transient' ||
          error.kind === 'rate_limited' ||
          error.kind === 'unauthorized')
      )
        throw error;
      // A broken list file never hides the boards: they stay in path order.
      return files;
    }
  }

  /** Ids of cards that stood in earlier versions of the board file but are no longer in `current` (removed). */
  async function removedIds(
    remote: GitFilesRemote,
    commit: string,
    path: string,
    since: string | null,
    current: Set<string>,
    ctx: ConnectorContext,
  ): Promise<string[]> {
    const blobs = await remote.fileVersions(commit, path, since, 50, ctx.signal);
    const texts = await remote.readBlobs(blobs, MAX_FILE_BYTES, ctx.signal);
    const gone = new Set<string>();
    for (const text of texts.values()) {
      try {
        for (const c of readCards(parseDocument(text), config))
          if (!current.has(c.externalId)) gone.add(c.externalId);
      } catch {
        // An old version that cannot be read says nothing about removals.
      }
    }
    return [...gone].sort();
  }

  async function readDocument(
    remote: GitFilesRemote,
    file: TreeFile,
    ctx: ConnectorContext,
  ): Promise<BoardDocument> {
    if (file.size > MAX_FILE_BYTES)
      throw new SyncError('permanent', 'The board file is larger than 2 MiB.');
    const texts = await remote.readBlobs([file.blob], MAX_FILE_BYTES, ctx.signal);
    const text = texts.get(file.blob);
    if (text === undefined) throw new SyncError('permanent', 'The board file could not be read.');
    return parseDocument(text, { keepLayout: true });
  }

  /** Card versions of the board file at a commit; `null` if the file is missing or cannot be read. */
  async function versionsAt(
    remote: GitFilesRemote,
    commit: string,
    path: string,
    ctx: ConnectorContext,
  ): Promise<Map<string, string> | null> {
    const file = (await remote.listFiles(commit, path, ctx.signal)).find((f) => f.path === path);
    if (!file || file.size > MAX_FILE_BYTES) return null;
    try {
      const cards = readCards(await readDocument(remote, file, ctx), config);
      return new Map(cards.map((c) => [c.externalId, c.version]));
    } catch (error) {
      if (error instanceof SyncError && error.kind === 'transient') throw error;
      return null;
    }
  }

  /**
   * Which cards wait in a pull request (`open`) or were in one that was closed without merging (`closed`). Only
   * boards Runlane has pushed for have such a branch; others cost no provider call.
   */
  async function reviewStates(
    remote: GitFilesRemote,
    base: string,
    path: string,
    ctx: ConnectorContext,
  ): Promise<Map<string, NonNullable<ExternalItem['review']>>> {
    const states = new Map<string, NonNullable<ExternalItem['review']>>();
    if (config.writeMode !== 'pull_request' || !remote.pullRequests.latestPullRequest)
      return states;
    const current = await versionsAt(remote, base, path, ctx);
    if (!current) return states;
    for (let n = 1; n <= MAX_PR_BRANCHES; n += 1) {
      const branch = nthBranch(path, n);
      const tipCommit =
        (await remote.fetchBranch(branch, 'pull', ctx.signal))?.commit ??
        (await remote.lastTip(branch, ctx.signal));
      if (!tipCommit) break;
      const pr = await latestPullRequest(remote, branch);
      if (!pr || pr.state === 'merged') break;
      const forked = await remote.mergeBase(base, tipCommit, ctx.signal);
      const proposed = await versionsAt(remote, tipCommit, path, ctx);
      const before = forked ? await versionsAt(remote, forked, path, ctx) : null;
      if (proposed && before) {
        for (const id of new Set([...proposed.keys(), ...before.keys()])) {
          const wanted = proposed.get(id);
          // Changed by the branch and not (yet) what the configured branch holds.
          if (wanted === before.get(id) || wanted === current.get(id)) continue;
          states.set(id, { state: pr.state === 'open' ? 'open' : 'closed', url: pr.url });
        }
      }
      if (pr.state === 'open') break;
    }
    return states;
  }

  /** `branch@head:state` for every sync branch of a board; the host is asked sparingly for the state. */
  async function branchStates(
    remote: GitFilesRemote,
    path: string,
    heads: ReadonlyMap<string, string>,
    ctx: ConnectorContext,
  ): Promise<string[]> {
    const known = seenBranches.get(deps.remote) ?? new Map<string, SeenBranch>();
    seenBranches.set(deps.remote, known);
    const out: string[] = [];
    for (let n = 1; n <= MAX_PR_BRANCHES; n += 1) {
      const branch = nthBranch(path, n);
      const head = heads.get(branch);
      if (!head) continue;
      const key = `${sourceKey}\n${branch}`;
      let seen = known.get(key);
      const now = ctx.now().getTime();
      const waiting = seen && (seen.state === null || seen.state === 'open');
      if (!seen || seen.head !== head || (waiting && now - seen.at >= PR_CHECK_MS)) {
        try {
          seen = { head, state: (await latestPullRequest(remote, branch))?.state ?? null, at: now };
          known.set(key, seen);
        } catch {
          // The host does not answer for pull requests: the boards are still watched, the state is asked again.
          seen = { head, state: seen?.state ?? null, at: now };
        }
      }
      out.push(`${branch}@${head}:${seen.state ?? ''}`);
    }
    return out;
  }

  async function latestPullRequest(remote: GitFilesRemote, branch: string): Promise<PrInfo | null> {
    try {
      return (await remote.pullRequests.latestPullRequest?.(remote.repo, branch)) ?? null;
    } catch (error) {
      throw providerFailure(error);
    }
  }

  /** The branch a pull request goes to: the first whose pull request was not closed without merging. */
  async function openBranch(remote: GitFilesRemote, boardId: string): Promise<string> {
    for (let n = 1; n <= MAX_PR_BRANCHES; n += 1) {
      const branch = nthBranch(boardId, n);
      if ((await latestPullRequest(remote, branch))?.state !== 'closed') return branch;
    }
    throw new SyncError('permanent', 'Too many closed pull requests for this board.');
  }

  /** Ids of the columns a card stood in, newest first, from the history of the board file. */
  async function earlierColumns(
    remote: GitFilesRemote,
    commit: string,
    path: string,
    ids: string[],
    ctx: ConnectorContext,
  ): Promise<Map<string, string[]>> {
    const found = new Map<string, string[]>(ids.map((id) => [id, []]));
    const blobs = await remote.fileVersions(commit, path, null, 50, ctx.signal);
    const texts = await remote.readBlobs(blobs, MAX_FILE_BYTES, ctx.signal);
    for (const blob of blobs) {
      const text = texts.get(blob);
      if (text === undefined) continue;
      try {
        const doc = parseDocument(text);
        for (const [id, columns] of found) {
          const card = findCard(doc, config, id);
          const column = card ? getPath(card, config.mapping.cardColumn) : undefined;
          if (typeof column !== 'string' && typeof column !== 'number') continue;
          if (!columns.includes(String(column))) columns.push(String(column));
        }
      } catch {
        // An old version that cannot be read says nothing about columns.
      }
    }
    return found;
  }

  function applyChange(
    doc: BoardDocument,
    change: Change,
    versions: ReadonlySet<string> | null,
    history: ReadonlyMap<string, string[]> = new Map(),
  ): { result: ChangeResult | null; changed: boolean } {
    const key = change.idempotencyKey;
    const reject = (
      code: 'field_not_writable' | 'invalid_value' | 'not_supported' | 'not_found',
    ) => ({
      result: { status: 'rejected', idempotencyKey: key, code } as const,
      changed: false,
    });
    // Plain fields write to their path; a derived field with `write` writes the id of a matching column.
    const writes = new Map<string, unknown>();
    /** Columns to add once the change is known to be applied, by the path their id goes to. */
    const added = new Map<string, string>();
    /** Fields there is no place for: not written, the others of the change are. */
    const skipped: string[] = [];
    const target =
      change.op !== 'create' && change.externalId ? findCard(doc, config, change.externalId) : null;
    const earlier = history.get(change.externalId ?? '') ?? [];
    if (change.op === 'delete') return applyDelete(doc, change, target, versions);
    const left = () => (skipped.length > 0 ? { skipped } : {});
    for (const [field, value] of Object.entries(change.fields)) {
      const path = config.mapping.fields[field];
      const rule = config.mapping.derived[field];
      if (protectedKeys.has(field) || (config.allowWrite && !config.allowWrite.includes(field)))
        return reject('field_not_writable');
      if (path) {
        if (path === config.mapping.cardId) return reject('field_not_writable');
        writes.set(path, value);
      } else if (rule?.kind === 'rules' && rule.write) {
        if (typeof value !== 'string') return reject('invalid_value');
        const column = columnForDerivedValue(doc, config, field, value, target, earlier);
        if (!column) {
          if (change.op !== 'update') return reject('invalid_value');
          skipped.push(field);
        } else if ('create' in column) added.set(rule.write.path, column.create);
        else writes.set(rule.write.path, column.id);
      } else return reject('field_not_writable');
    }
    // A column only counts if the card then reads back with the value: other rules of the card may say otherwise.
    for (const [field, value] of change.op === 'update' && target
      ? Object.entries(change.fields)
      : []) {
      const rule = config.mapping.derived[field];
      if (rule?.kind !== 'rules' || !rule.write || skipped.includes(field)) continue;
      if (readsBack(doc, target!, writes, added, field) === value) continue;
      skipped.push(field);
      writes.delete(rule.write.path);
      added.delete(rule.write.path);
    }
    if (change.op === 'create') {
      const id = createdCardId(key);
      const existing = findCard(doc, config, id);
      if (existing) {
        return {
          result: {
            status: 'applied',
            idempotencyKey: key,
            externalId: id,
            version: cardVersion(existing),
          },
          changed: false,
        };
      }
      for (const [path, title] of added) writes.set(path, appendColumn(doc, config, title));
      const card: Record<string, unknown> = {};
      setPath(card, config.mapping.cardId, id);
      for (const [path, value] of writes) setPath(card, path, value);
      appendCard(doc, config, card);
      return {
        result: {
          status: 'applied',
          idempotencyKey: key,
          externalId: id,
          version: cardVersion(card),
        },
        changed: true,
      };
    }
    const card = target;
    if (!card || !change.externalId) return reject('not_found');
    const current = cardVersion(card);
    const alreadyThere =
      added.size === 0 &&
      [...writes].every(
        ([path, value]) => JSON.stringify(getPath(card, path)) === JSON.stringify(value),
      );
    if (alreadyThere) {
      return {
        result: {
          status: 'applied',
          idempotencyKey: key,
          externalId: change.externalId,
          version: current,
          ...left(),
        },
        changed: false,
      };
    }
    if (
      current !== change.baseVersion &&
      !(versions && change.baseVersion && versions.has(change.baseVersion))
    ) {
      return {
        result: {
          status: 'conflict',
          idempotencyKey: key,
          code: 'version_mismatch',
          currentVersion: current,
        },
        changed: false,
      };
    }
    for (const [path, title] of added) writes.set(path, appendColumn(doc, config, title));
    for (const [path, value] of writes) patchCardField(card, path, value);
    return {
      result: {
        status: 'applied',
        idempotencyKey: key,
        externalId: change.externalId,
        version: cardVersion(card),
        ...left(),
      },
      changed: true,
    };
  }

  /** What `field` of the card would be after these writes, tried on a copy of the board. */
  function readsBack(
    doc: BoardDocument,
    card: Record<string, unknown>,
    writes: ReadonlyMap<string, unknown>,
    added: ReadonlyMap<string, string>,
    field: string,
  ): unknown {
    const trial = structuredClone({ ...doc, layout: null });
    const copy = findCard(trial, config, cardIdOf(card, config)!)!;
    for (const [path, title] of added)
      patchCardField(copy, path, appendColumn(trial, config, title));
    for (const [path, value] of writes) patchCardField(copy, path, value);
    return cardFields(copy, config, trial)[field];
  }

  /** Takes the card out of the file (the engine asks only where deletions are passed on). */
  function applyDelete(
    doc: BoardDocument,
    change: Change,
    card: Record<string, unknown> | null,
    versions: ReadonlySet<string> | null,
  ): { result: ChangeResult; changed: boolean } {
    const key = change.idempotencyKey;
    if (!change.externalId)
      return {
        result: { status: 'rejected', idempotencyKey: key, code: 'not_found' },
        changed: false,
      };
    const applied: ChangeResult = {
      status: 'applied',
      idempotencyKey: key,
      externalId: change.externalId,
      version: 'removed',
    };
    if (!card) return { result: applied, changed: false };
    const current = cardVersion(card);
    if (
      change.baseVersion &&
      current !== change.baseVersion &&
      !versions?.has(change.baseVersion)
    ) {
      return {
        result: {
          status: 'conflict',
          idempotencyKey: key,
          code: 'version_mismatch',
          currentVersion: current,
        },
        changed: false,
      };
    }
    removeCard(doc, config, card);
    return { result: applied, changed: true };
  }

  return {
    describe: () => describeConnector(config),

    async probe(ctx): Promise<ProbeState> {
      guard(ctx);
      return guarded(ctx, async () => {
        const remote = remoteFor(ctx);
        // Boards and cards all come from the configured branch: its tip says whether anything changed.
        let head = await remote.remoteHead(config.branch, 'probe', ctx.signal);
        if (!head) throw new SyncError('not_found', 'The branch does not exist.');
        let files: TreeFile[];
        try {
          files = await matching(remote, head, ctx);
        } catch {
          // The mirror does not have this commit yet.
          head = (await tip(remote, 'probe', ctx)).commit;
          files = await matching(remote, head, ctx);
        }
        const boards: Record<string, string> = {};
        const written: Record<string, string[]> = {};
        // Pull request mode: a board also changes with its sync branches and their pull requests.
        const heads =
          config.writeMode === 'pull_request' && remote.pullRequests.latestPullRequest
            ? await remote.remoteHeads(PR_BRANCH_PREFIX, 'probe', ctx.signal)
            : new Map<string, string>();
        const all: string[] = [];
        for (const file of files.slice(0, 5000)) {
          boards[file.path] = file.blob;
          const reviews = heads.size > 0 ? await branchStates(remote, file.path, heads, ctx) : [];
          if (reviews.length > 0) {
            boards[file.path] = `${file.blob}+${shortHash(reviews.join('\n'))}`;
            all.push(...reviews);
          }
          const mine = own.get(ownKey(file.path));
          if (mine?.blob === file.blob) written[file.path] = mine.earlier;
        }
        const revision = all.length > 0 ? `${head}+${shortHash(all.join('\n'))}` : head;
        return { revision, boards, own: written };
      });
    },

    async listBoards(input, ctx): Promise<BoardPage> {
      guard(ctx);
      return guarded(ctx, async () => {
        const remote = remoteFor(ctx);
        const cursor = parseCursor(input.cursor);
        let head: BranchTip | { commit: string; committedAt: string };
        if (cursor) head = { commit: cursor.commit, committedAt: toIso(ctx.now()) };
        else head = await tip(remote, 'listBoards', ctx);
        const files = await ordered(
          remote,
          await matching(remote, head.commit, ctx),
          head.commit,
          ctx,
        );
        const offset = cursor?.offset ?? 0;
        const slice = files.slice(offset, offset + BOARDS_PER_PAGE);
        const texts = await remote.readBlobs(
          slice.filter((f) => f.size <= MAX_FILE_BYTES).map((f) => f.blob),
          MAX_FILE_BYTES,
          ctx.signal,
        );
        const updatedAt = 'committedAt' in head ? head.committedAt : toIso(ctx.now());
        const boards = slice.map((file) => {
          const text = texts.get(file.blob);
          try {
            if (text === undefined) throw new Error('unreadable');
            const doc = parseDocument(text);
            const columns = boardColumns(doc, config);
            return {
              boardId: file.path,
              name: boardName(doc, config, file.path),
              updatedAt,
              ...(columns ? { columns } : {}),
            };
          } catch {
            // A broken file is still listed; its own pull reports the error and stops nothing else.
            return {
              boardId: file.path,
              name: boardName(
                { root: {}, indent: 2, eol: '\n', trailingNewline: true },
                config,
                file.path,
              ),
              updatedAt,
            };
          }
        });
        const end = offset + slice.length;
        return {
          boards,
          nextCursor: end < files.length ? `${head.commit}:${end}` : null,
          truncated: false,
        };
      });
    },

    async pull(input, ctx): Promise<PullPage> {
      guard(ctx);
      return guarded(ctx, async () => {
        const remote = remoteFor(ctx);
        const cursor = parseCursor(input.cursor);
        const commit = cursor ? cursor.commit : (await tip(remote, 'pull', ctx)).commit;
        const files = await remote.listFiles(commit, input.boardId, ctx.signal);
        const file = files.find((f) => f.path === input.boardId);
        if (!file || !matcher.test(file.path))
          throw new SyncError('not_found', 'The board file does not exist.');
        const doc = await readDocument(remote, file, ctx);
        const read = readCardsLenient(doc, config);
        // A card with a field that is too large is skipped like a card without an id; it never stops the board.
        const cards: (ParsedCard & { fields: Fields })[] = [];
        let skipped = read.skipped;
        /** Cards with an ID that could not be read: they exist, so they are not deleted. */
        const unreadable: string[] = [];
        for (const parsed of read.cards) {
          try {
            cards.push({ ...parsed, fields: cardFields(parsed.card, config, doc) });
          } catch (error) {
            if (!(error instanceof SyncError) || error.kind !== 'invalid_config') throw error;
            skipped += 1;
            unreadable.push(parsed.externalId);
          }
        }
        const updatedAt = await remote.fileCommittedAt(commit, file.path, ctx.signal);
        // Cards that were taken out of the file are reported as deleted (the engine archives, never deletes).
        const gone = await removedIds(
          remote,
          commit,
          file.path,
          input.since,
          new Set(read.cards.map((c) => c.externalId)),
          ctx,
        );
        const review = await reviewStates(remote, commit, file.path, ctx);
        const total = cards.length + gone.length;
        const offset = cursor?.offset ?? 0;
        const items: ExternalItem[] = [];
        for (let at = offset; at < Math.min(total, offset + ITEMS_PER_PAGE); at += 1) {
          const card = cards[at];
          if (card) {
            items.push({
              externalId: card.externalId,
              version: card.version,
              updatedAt,
              fields: card.fields,
              ...(review.has(card.externalId) ? { review: review.get(card.externalId)! } : {}),
            });
          } else {
            items.push({
              externalId: gone[at - cards.length]!,
              version: 'removed',
              updatedAt,
              fields: {},
              deleted: true,
            });
          }
        }
        const end = offset + items.length;
        return {
          items,
          nextCursor: end < total ? `${commit}:${end}` : null,
          truncated: false,
          // Every card of the file is listed or named as unreadable: a known one that is neither no longer exists.
          complete: true,
          ...(offset === 0 && unreadable.length > 0 ? { unreadable } : {}),
          // Reported once per pull (first page), so the run counts every skipped card exactly once.
          ...(offset === 0 && skipped > 0 ? { skipped } : {}),
        };
      });
    },

    async push(input, ctx): Promise<ChangeResult[]> {
      guard(ctx);
      return guarded(ctx, async () => {
        const remote = remoteFor(ctx);
        const inPr = config.writeMode === 'pull_request';
        const prBranch = inPr
          ? await openBranch(remote, input.boardId)
          : pullRequestBranch(input.boardId);
        const targetBranch = inPr ? prBranch : config.branch;
        let results: ChangeResult[] = [];

        for (let attempt = 0; attempt < 2; attempt += 1) {
          const base = await tip(remote, 'push', ctx);
          const baseFile = (await matching(remote, base.commit, ctx)).find(
            (f) => f.path === input.boardId,
          );
          if (!baseFile) throw new SyncError('not_found', 'The board file does not exist.');
          // In pull request mode the patch goes on top of the pull request branch if it exists.
          let prTip = inPr ? await remote.fetchBranch(prBranch, 'push', ctx.signal) : null;
          // An old pull request branch that is already contained in the base (merged) starts over from the base.
          if (prTip && (await remote.isAncestor(prTip.commit, base.commit, ctx.signal)))
            prTip = null;
          const effective = prTip ?? base;
          const file = prTip
            ? ((await remote.listFiles(prTip.commit, input.boardId, ctx.signal)).find(
                (f) => f.path === input.boardId,
              ) ?? baseFile)
            : baseFile;
          const doc = await readDocument(remote, file, ctx);
          // Versions of the same cards on the base branch: a pull based on them is still current.
          const baseVersions = new Set<string>();
          if (prTip) {
            for (const c of readCards(await readDocument(remote, baseFile, ctx), config))
              baseVersions.add(c.version);
          }
          // Where cards stood before: needed only when a change writes a field that decides the column.
          const moved = input.changes.filter(
            (c) =>
              c.op === 'update' &&
              c.externalId &&
              Object.keys(c.fields).some((f) => config.mapping.derived[f]?.kind === 'rules'),
          );
          const history = moved.length
            ? await earlierColumns(
                remote,
                effective.commit,
                file.path,
                moved.map((c) => c.externalId!),
                ctx,
              )
            : undefined;
          results = [];
          let changed = false;
          const touched = { cards: 0, fields: new Set<string>() };
          for (const change of input.changes) {
            const outcome = applyChange(doc, change, prTip ? baseVersions : null, history);
            results.push(outcome.result!);
            changed ||= outcome.changed;
            if (outcome.changed) {
              touched.cards += 1;
              const skipped = outcome.result?.status === 'applied' ? outcome.result.skipped : [];
              if (change.op === 'delete') touched.fields.add('entfernt');
              for (const field of Object.keys(change.fields))
                if (!skipped?.includes(field)) touched.fields.add(field);
            }
          }
          if (changed) {
            const extra = await changeLogFile(remote, effective.commit, file.path, touched, ctx);
            const commit = await remote.commitFile(
              {
                parent: effective.commit,
                path: file.path,
                mode: file.mode,
                text: serializeDocument(doc),
                ...(extra ? { extra: [extra] } : {}),
                message: `Runlane sync: update ${file.path}`,
                author: config.author,
              },
              ctx.signal,
            );
            const sent = await remote.push(commit, targetBranch, ctx.signal);
            if (sent === 'rejected') {
              if (attempt === 0) continue;
              // The branch moved twice: nothing was written, the engine decides by its conflict rule.
              results = results.map((r, i) =>
                r.status === 'applied' && input.changes[i]
                  ? {
                      status: 'conflict',
                      idempotencyKey: r.idempotencyKey,
                      code: 'version_mismatch',
                      currentVersion: null,
                    }
                  : r,
              );
              return results;
            }
            if (!inPr) {
              const written = (await remote.listFiles(commit, file.path, ctx.signal)).find(
                (f) => f.path === file.path,
              );
              const before = own.get(ownKey(file.path));
              if (written && written.blob !== file.blob)
                own.set(ownKey(file.path), {
                  blob: written.blob,
                  earlier: [file.blob, ...(before?.blob === file.blob ? before.earlier : [])].slice(
                    0,
                    20,
                  ),
                });
            }
          }
          if (inPr && changed) await ensurePullRequest(remote, prBranch, input.boardId, doc);
          else if (inPr && prTip)
            await ensurePullRequest(remote, prBranch, input.boardId, doc).catch(() => undefined);
          return results;
        }
        return results;
      });
    },
  };

  /**
   * The change log file with one more entry (`changeLog`), to be committed together with the board file. A missing
   * file is created, a file that is not a log is left alone (the sync never destroys what it does not understand).
   */
  async function changeLogFile(
    remote: GitFilesRemote,
    commit: string,
    boardPath: string,
    touched: { cards: number; fields: Set<string> },
    ctx: ConnectorContext,
  ): Promise<{ path: string; mode: string; text: string } | null> {
    const log = config.changeLog;
    if (!log) return null;
    const existing = (await remote.listFiles(commit, log.path, ctx.signal)).find(
      (f) => f.path === log.path,
    );
    let doc: BoardDocument = { root: { entries: [] }, indent: 2, eol: '\n', trailingNewline: true };
    if (existing) {
      if (existing.size > MAX_FILE_BYTES) return null;
      const text = (await remote.readBlobs([existing.blob], MAX_FILE_BYTES, ctx.signal)).get(
        existing.blob,
      );
      if (text === undefined) return null;
      try {
        doc = parseDocument(text, { keepLayout: true });
      } catch {
        return null;
      }
      if (doc.root['entries'] !== undefined && !Array.isArray(doc.root['entries'])) return null;
    }
    const entries = Array.isArray(doc.root['entries']) ? (doc.root['entries'] as unknown[]) : [];
    const name = (boardPath.split('/').at(-1) ?? boardPath).replace(/\.[^.]+$/, '');
    // Counts and field names only: no card titles or other content in the log.
    entries.unshift({
      at: ctx.now().toISOString(),
      project: name,
      kind: log.kind,
      what: `${touched.cards} Karte(n) aktualisiert: ${[...touched.fields].sort().join(', ')}`,
      why: 'Abgleich mit Runlane',
      by: log.by,
    });
    doc.root['entries'] = entries.slice(0, log.limit);
    return { path: log.path, mode: existing?.mode ?? '100644', text: serializeDocument(doc) };
  }

  async function ensurePullRequest(
    remote: GitFilesRemote,
    branch: string,
    boardId: string,
    doc: BoardDocument,
  ): Promise<void> {
    try {
      const existing = await remote.pullRequests.findPullRequest(remote.repo, branch);
      if (existing) return;
      await remote.pullRequests.openPullRequest(remote.repo, {
        head: branch,
        base: config.branch,
        title: `Runlane sync: ${boardName(doc, config, boardId)}`.slice(0, 200),
        body: `Changes from the Runlane board sync for \`${boardId}\`. Review and merge to apply them.`,
      });
    } catch (error) {
      throw providerFailure(error);
    }
  }
}

export function gitFilesFactory(deps: GitFilesDeps): ConnectorFactory<GitFilesConfig> {
  return {
    configSchema: gitFilesInputSchema,
    create: (config) => createGitFilesConnector(deps, config),
  };
}

export { DESCRIBE_CONFIG, cardIdOf };
