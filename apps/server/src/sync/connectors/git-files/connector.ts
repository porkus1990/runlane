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
  type PullPage,
} from '@runlane/sync-sdk';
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

/** Branch of the pull request for one board file. */
export function pullRequestBranch(boardId: string): string {
  const slug = boardId
    .replace(/\.[^./]+$/, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `runlane/sync/${slug || 'board'}-${shortHash(boardId)}`;
}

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
    capabilities: ['pull', 'push'],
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
    return parseDocument(text);
  }

  function applyChange(
    doc: BoardDocument,
    change: Change,
    versions: ReadonlySet<string> | null,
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
      change.op === 'update' && change.externalId ? findCard(doc, config, change.externalId) : null;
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
        const column = columnForDerivedValue(doc, config, field, value, target);
        if (!column) {
          if (change.op !== 'update') return reject('invalid_value');
          skipped.push(field);
        } else if ('create' in column) added.set(rule.write.path, column.create);
        else writes.set(rule.write.path, column.id);
      } else return reject('field_not_writable');
    }
    if (change.op === 'delete') return reject('not_supported');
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

  return {
    describe: () => describeConnector(config),

    async probe(ctx): Promise<string> {
      guard(ctx);
      return guarded(ctx, async () => {
        // Boards and cards all come from the configured branch: its tip says whether anything changed.
        const head = await remoteFor(ctx).remoteHead(config.branch, 'probe', ctx.signal);
        if (!head) throw new SyncError('not_found', 'The branch does not exist.');
        return head;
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
        for (const parsed of read.cards) {
          try {
            cards.push({ ...parsed, fields: cardFields(parsed.card, config, doc) });
          } catch (error) {
            if (!(error instanceof SyncError) || error.kind !== 'invalid_config') throw error;
            skipped += 1;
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
        const prBranch = pullRequestBranch(input.boardId);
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
          results = [];
          let changed = false;
          const touched = { cards: 0, fields: new Set<string>() };
          for (const change of input.changes) {
            const outcome = applyChange(doc, change, prTip ? baseVersions : null);
            results.push(outcome.result!);
            changed ||= outcome.changed;
            if (outcome.changed) {
              touched.cards += 1;
              const skipped = outcome.result?.status === 'applied' ? outcome.result.skipped : [];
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
        doc = parseDocument(text);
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
