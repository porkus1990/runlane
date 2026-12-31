/** Git hosting adapter (PLAN 8.1). A new host is one implementation of `GitProvider`. */

export interface RepoRef {
  owner: string;
  name: string;
}

export interface RepoInfo extends RepoRef {
  full_name: string;
  description: string;
  private: boolean;
  archived: boolean;
  default_branch: string;
  clone_url: string;
  html_url: string;
  language: string | null;
  pushed_at: string | null;
}

export interface ListReposOptions {
  /** User or organisation; without it every repository the token can see. */
  owner?: string;
  includeArchived?: boolean;
}

export interface CreateRepoOptions {
  name: string;
  private: boolean;
  description?: string;
  /** Organisation; without it the repository belongs to the token's user. */
  owner?: string;
  template?: RepoRef;
}

export interface IssueInfo {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string[];
  url: string;
  /** Time of the last change on the host, comments included. */
  updated_at?: string;
}

export interface IssueSyncOptions {
  state?: 'open' | 'closed' | 'all';
  /** Only issues changed since then (ISO time). */
  since?: string;
  /** First page to read (1-based); used to continue a truncated pass. */
  page?: number;
  /** ETag of the first page from an earlier answer to exactly this request. */
  etag?: string | null;
  /** Upper bound of pages per call. */
  maxPages?: number;
}

export interface IssueSyncPage {
  issues: IssueInfo[];
  /** The host answered 304: nothing changed since `etag`. */
  notModified: boolean;
  /** ETag of the first page, if the host sent one. */
  etag: string | null;
  /** More pages exist than were read; continue at `nextPage`. Never silent. */
  truncated: boolean;
  nextPage: number | null;
  /** Items read in this call (pull requests included), for the notice. */
  loaded: number;
}

export interface IssueComment {
  id: number;
  body: string;
  author: string;
  created_at: string;
}

export interface IssueInput {
  title: string;
  body?: string;
  labels?: string[];
}

export interface PrInfo {
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  title: string;
  head: string;
  head_sha: string;
  previewPath?: string;
  previewSize?: { width: number; height: number };
  base: string;
  /** Set only if it applies: not ready to merge, or from a copy of the repository. */
  draft?: true;
  fork?: true;
  /** The host says the branch does not merge into its base as it is. */
  conflicting?: true;
}

/** Snapshot for automation, never inferred from the PR description or webhook payload. */
export interface PullProof {
  pull: PrInfo;
  baseSha: string;
  mergedSha: string | null;
  /** Includes both sides of renames. Null means the provider could not prove completeness. */
  paths: string[] | null;
  /** Null unless every relevant check finished successfully. Neutral and skipped do not count. */
  checks: string[] | null;
  /** Includes provider-specific review, conflict, branch protection and required check rules. */
  protectedMerge: boolean;
}

export interface NewPullRequest {
  head: string;
  base: string;
  title: string;
  body: string;
}

/** `not_run`: the host refused to start the check (e.g. billing), so it says nothing about the code. */
export type CheckState = 'pending' | 'success' | 'failure' | 'not_run';

export interface CheckInfo {
  name: string;
  state: CheckState;
  url: string | null;
}

/** `none`: the commit has no checks (or the token may not read them). */
export type CheckRollup = 'none' | CheckState;

export function rollupChecks(checks: readonly CheckInfo[]): CheckRollup {
  if (checks.length === 0) return 'none';
  if (checks.some((c) => c.state === 'failure')) return 'failure';
  if (checks.some((c) => c.state === 'pending')) return 'pending';
  return checks.some((c) => c.state === 'not_run') ? 'not_run' : 'success';
}

export interface WebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  /** Exactly the bytes received; the signature covers them. */
  body: Buffer | string;
}

/**
 * What a webhook delivery points at. It is only a hint: the state is always fetched again, so a
 * payload can never set it.
 */
export interface ProviderEvent {
  type: 'pull_request' | 'checks' | 'issues';
  repo: RepoRef;
  /** Affected pull requests or issues; empty if the payload does not name them. */
  numbers: number[];
}

export interface GitProvider {
  readonly id: 'github' | 'gitea' | 'gitlab' | 'local';
  listRepos(options?: ListReposOptions): Promise<RepoInfo[]>;
  getRepo(owner: string, name: string): Promise<RepoInfo>;
  createRepo(options: CreateRepoOptions): Promise<RepoInfo>;
  listIssues(repo: RepoRef, options?: { state?: 'open' | 'closed' | 'all' }): Promise<IssueInfo[]>;
  /** Optional: incremental and resumable listing with conditional requests (GitHub). */
  syncIssues?(repo: RepoRef, options?: IssueSyncOptions): Promise<IssueSyncPage>;
  getReadme(repo: RepoRef): Promise<string | null>;
  getFile(repo: RepoRef, path: string): Promise<string | null>;
  /** Optional: hosts that can list them name the open pull requests (import analysis). */
  listOpenPullRequests?(repo: RepoRef): Promise<PrInfo[]>;
  openPullRequest(repo: RepoRef, pr: NewPullRequest): Promise<PrInfo>;
  /** The open pull request of a branch, if there is one. */
  findPullRequest(repo: RepoRef, head: string): Promise<PrInfo | null>;
  /** Optional: the newest pull request of a branch in any state (open, merged or closed). */
  latestPullRequest?(repo: RepoRef, head: string): Promise<PrInfo | null>;
  updatePullRequest(
    repo: RepoRef,
    number: number,
    patch: { title?: string; body?: string; state?: 'closed' },
  ): Promise<PrInfo>;
  getPullRequest(repo: RepoRef, number: number): Promise<PrInfo>;
  pullProof?(repo: RepoRef, number: number): Promise<PullProof>;
  /** Only implement if the provider atomically verifies *both* revisions, the target branch
   * and all protection rules at write time. A human merge endpoint is not a substitute. */
  mergeProtected?(
    repo: RepoRef,
    number: number,
    expected: {
      sha: string;
      base: string;
      baseSha: string;
    },
  ): Promise<void>;
  /** Optional PNG artifact tied to the exact commit being reviewed. */
  reviewImage?(repo: RepoRef, sha: string, side: 'before' | 'after'): Promise<string | null>;
  pullFiles?(
    repo: RepoRef,
    number: number,
  ): Promise<Array<{ filename: string; additions: number; deletions: number; patch?: string }>>;
  mergePullRequest?(
    repo: RepoRef,
    number: number,
    sha: string,
    method: 'merge' | 'squash' | 'rebase',
  ): Promise<void>;
  listChecks(repo: RepoRef, ref: string): Promise<CheckInfo[]>;
  createIssue(repo: RepoRef, issue: IssueInput): Promise<IssueInfo>;
  updateIssue(
    repo: RepoRef,
    number: number,
    patch: Partial<IssueInput> & { state?: 'open' | 'closed' },
  ): Promise<IssueInfo>;
  /** Oldest first. Without it, comments are not mirrored. */
  listIssueComments?(repo: RepoRef, number: number): Promise<IssueComment[]>;
  /** The created comment, so that mirroring recognises it again. */
  commentIssue(repo: RepoRef, number: number, body: string): Promise<IssueComment | void>;
  verifyWebhook(request: WebhookRequest): boolean;
  parseWebhook(request: WebhookRequest): ProviderEvent[];
  /** HTTPS clone address, with the token if one is given. Never log the result. */
  cloneUrl(repo: RepoRef, token?: string): string;
}

export type ProviderErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'rejected'
  | 'unsupported'
  | 'network';

export class ProviderError extends Error {
  code: ProviderErrorCode;
  status: number | null;
  /** Rate limits only: how long the host asks to wait. Never slept here, see `fetchWithRetry`. */
  retry_after_ms: number | null;

  constructor(
    code: ProviderErrorCode,
    message: string,
    status: number | null = null,
    retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = status;
    this.retry_after_ms = retryAfterMs;
  }
}
