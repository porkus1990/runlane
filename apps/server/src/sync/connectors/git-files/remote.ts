/**
 * The only way the `git-files` connector reaches a repository (SY-7). The connector itself is pure: it neither
 * starts processes nor reads files. Production uses `git-cli.ts`; tests use a local repository behind the same port.
 * Implementations throw `SyncError` only, with messages free of credentials.
 */
import type { GitProvider } from '@runlane/providers';

/** Why a call is made; lets test systems count and fail operations like the contract does. */
export type RemotePurpose = 'listBoards' | 'pull' | 'push' | 'probe';

export interface TreeFile {
  path: string;
  /** Object id of the file content. */
  blob: string;
  /** File mode as git stores it (`100644`). */
  mode: string;
  size: number;
}

export interface BranchTip {
  commit: string;
  /** Commit time, ISO 8601 with `Z`. */
  committedAt: string;
}

export interface CommitInput {
  parent: string;
  path: string;
  mode: string;
  text: string;
  /** More files that change in the same commit (for example a change log). */
  extra?: { path: string; mode: string; text: string }[];
  message: string;
  author: { name: string; email: string };
}

export type PullRequestPort = Pick<
  GitProvider,
  'findPullRequest' | 'openPullRequest' | 'latestPullRequest'
>;

export interface GitFilesRemote {
  /** Fetches the branch and returns its tip; `null` if the branch does not exist. */
  fetchBranch(
    branch: string,
    purpose: RemotePurpose,
    signal: AbortSignal,
  ): Promise<BranchTip | null>;
  /** Commit id of the branch on the host without fetching anything; `null` if the branch does not exist. */
  remoteHead(branch: string, purpose: RemotePurpose, signal: AbortSignal): Promise<string | null>;
  /** Branches on the host whose name starts with `prefix`, with their tips; nothing is fetched. */
  remoteHeads(
    prefix: string,
    purpose: RemotePurpose,
    signal: AbortSignal,
  ): Promise<Map<string, string>>;
  /** Tip of the branch as last fetched into the mirror; it stays when the host deletes the branch. */
  lastTip(branch: string, signal: AbortSignal): Promise<string | null>;
  /** Common ancestor of two fetched commits, `null` if there is none. */
  mergeBase(a: string, b: string, signal: AbortSignal): Promise<string | null>;
  /** Files below `prefix` (`''` = whole tree) of a commit that was fetched before. */
  listFiles(commit: string, prefix: string, signal: AbortSignal): Promise<TreeFile[]>;
  /** Content of the given blobs (UTF-8); blobs larger than `maxBytes` are not read and missing in the result. */
  readBlobs(blobs: string[], maxBytes: number, signal: AbortSignal): Promise<Map<string, string>>;
  /** True if `ancestor` is reachable from `descendant` (or equal). */
  isAncestor(ancestor: string, descendant: string, signal: AbortSignal): Promise<boolean>;
  /** Commit time of the last commit that touched `path`, ISO 8601 with `Z`. */
  fileCommittedAt(commit: string, path: string, signal: AbortSignal): Promise<string>;
  /**
   * Content ids of the earlier versions of one file: every commit (newest first, at most `limit`) that touched
   * `path` since `since` (`null` = whole history) plus the version before the oldest of them. A missing file in a
   * commit is left out. Used to find cards that were removed from the file.
   */
  fileVersions(
    commit: string,
    path: string,
    since: string | null,
    limit: number,
    signal: AbortSignal,
  ): Promise<string[]>;
  /** Creates (locally) a commit on top of `parent` that replaces one file; returns its id. Nothing is sent. */
  commitFile(input: CommitInput, signal: AbortSignal): Promise<string>;
  /** Sends the commit to `refs/heads/<branch>` WITHOUT force; `rejected` if the branch moved (not a fast-forward). */
  push(commit: string, branch: string, signal: AbortSignal): Promise<'ok' | 'rejected'>;
  /** Pull requests of the repository (pull-request mode). */
  pullRequests: PullRequestPort;
  /** Repository reference for `PullRequestPort` calls. */
  repo: { owner: string; name: string };
}

/** Builds a remote for one call from the configuration and the credentials of the connection. */
export type GitFilesRemoteFactory = (
  config: import('./config.ts').GitFilesConfig,
  credentials: Readonly<Record<string, unknown>>,
) => GitFilesRemote;
