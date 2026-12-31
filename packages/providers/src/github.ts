/**
 * GitHub with a fine-grained personal access token (PLAN 8.1). The API address is fixed so that a
 * token can never be sent to another host (DECISIONS.md D-53).
 *
 * Sources (read 12.12.2026):
 * https://docs.github.com/en/rest/repos/repos
 * https://docs.github.com/en/rest/pulls/pulls
 * https://docs.github.com/en/rest/issues
 * https://docs.github.com/en/rest/repos/contents
 * https://docs.github.com/en/rest/checks/runs
 * https://docs.github.com/en/rest/actions/workflow-runs
 * https://docs.github.com/en/rest/commits/statuses
 * https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
 * https://docs.github.com/en/webhooks/webhook-events-and-payloads
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { fetchWithRetry, rateLimitWaitMs, type RetryOptions } from './retry.ts';
import {
  ProviderError,
  type IssueSyncOptions,
  type IssueSyncPage,
  type CheckInfo,
  type CheckState,
  type GitProvider,
  type IssueComment,
  type IssueInfo,
  type PrInfo,
  type ProviderEvent,
  type RepoInfo,
  type RepoRef,
  type WebhookRequest,
} from './types.ts';

const API = 'https://api.github.com';
// Version header: https://docs.github.com/en/rest/about-the-rest-api/api-versions
const API_VERSION = '2022-11-28';
const MAX_PAGES = 20;

export interface GithubOptions {
  token: string;
  webhookSecret?: string;
  fetcher?: typeof fetch;
  /** Retry behaviour; tests inject sleep/random/now. */
  retry?: RetryOptions;
}

const NAME = /^[A-Za-z0-9_.-]+$/;

/** One path component from stored data; rejects traversal. */
function segment(value: string): string {
  if (!NAME.test(value) || value === '.' || value === '..') {
    throw new ProviderError('rejected', 'Ungültiger Repository-Name.');
  }
  return value;
}

const repoPath = (repo: RepoRef) => `/repos/${segment(repo.owner)}/${segment(repo.name)}`;

export function githubCloneUrl(repo: RepoRef, token?: string): string {
  const auth = token ? `x-access-token:${encodeURIComponent(token)}@` : '';
  return `https://${auth}github.com/${segment(repo.owner)}/${segment(repo.name)}.git`;
}

export function signWebhook(secret: string, body: Buffer | string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function header(request: WebhookRequest, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function verifyGithubSignature(secret: string, request: WebhookRequest): boolean {
  const given = Buffer.from(header(request, 'x-hub-signature-256') ?? '');
  const expected = Buffer.from(signWebhook(secret, request.body));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

interface RawRepo {
  name: string;
  full_name: string;
  owner: { login: string };
  description: string | null;
  private: boolean;
  archived: boolean;
  default_branch: string;
  clone_url: string;
  html_url: string;
  language: string | null;
  pushed_at: string | null;
}

interface RawPr {
  number: number;
  html_url: string;
  state: 'open' | 'closed';
  title: string;
  merged?: boolean;
  merged_at?: string | null;
  body?: string | null;
  head: { ref: string; sha: string; repo?: { full_name: string } | null };
  base: { ref: string; sha?: string; repo?: { full_name: string } };
  merge_commit_sha?: string | null;
  changed_files?: number;
  draft?: boolean;
  mergeable?: boolean | null;
}

interface RawIssue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  labels: (string | { name?: string })[];
  html_url: string;
  updated_at?: string;
  pull_request?: unknown;
}

interface RawComment {
  id: number;
  body?: string | null;
  user: { login: string } | null;
  created_at: string;
}

const toComment = (c: RawComment): IssueComment => ({
  id: c.id,
  body: c.body ?? '',
  author: c.user?.login ?? 'unbekannt',
  created_at: c.created_at,
});

const toRepo = (r: RawRepo): RepoInfo => ({
  owner: r.owner.login,
  name: r.name,
  full_name: r.full_name,
  description: r.description ?? '',
  private: r.private,
  archived: r.archived,
  default_branch: r.default_branch,
  clone_url: r.clone_url,
  html_url: r.html_url,
  language: r.language,
  pushed_at: r.pushed_at,
});

// A text label only. Never fetch a URL supplied by the pull request.
function previewLabel(body?: string | null) {
  const path = body?.match(/^Runlane-Preview: (?:https:\/\/)?([a-z0-9._/-]{1,120})\s*$/im)?.[1];
  const size = body?.match(
    /^Runlane-Preview-Size: ([0-9]{1,5}(?:\.[0-9]{1,6})?)x([0-9]{1,5}(?:\.[0-9]{1,6})?)[ \t]*\r?$/im,
  );
  const width = Number(size?.[1]),
    height = Number(size?.[2]);
  return {
    ...(path ? { previewPath: path } : {}),
    ...(width >= 1 && height >= 1 && width <= 16384 && height <= 16384
      ? { previewSize: { width, height } }
      : {}),
  };
}
const toPr = (p: RawPr): PrInfo => ({
  number: p.number,
  url: p.html_url,
  state: p.merged || p.merged_at ? 'merged' : p.state,
  title: p.title,
  head: p.head.ref,
  head_sha: p.head.sha,
  ...previewLabel(p.body),
  base: p.base.ref,
  ...(p.draft ? { draft: true as const } : {}),
  ...(p.mergeable === false ? { conflicting: true as const } : {}),
  ...(p.head.repo !== undefined &&
  p.base.repo &&
  p.head.repo?.full_name.toLowerCase() !== p.base.repo.full_name.toLowerCase()
    ? { fork: true as const }
    : {}),
});

const toIssue = (i: RawIssue): IssueInfo => ({
  number: i.number,
  title: i.title,
  body: i.body ?? '',
  state: i.state,
  labels: i.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? ''))),
  url: i.html_url,
  ...(i.updated_at ? { updated_at: i.updated_at } : {}),
});

/** Conclusion of a check run or workflow run. */
function runState(status: string | null, conclusion: string | null): CheckState {
  if (status !== 'completed') return 'pending';
  return ['success', 'neutral', 'skipped'].includes(conclusion ?? '') ? 'success' : 'failure';
}

export function createGithubProvider(options: GithubOptions): GitProvider {
  const fetcher = options.fetcher ?? fetch;

  async function send(
    method: string,
    url: string,
    body?: unknown,
    extra: Record<string, string> = {},
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetchWithRetry(
        method,
        () =>
          fetcher(url, {
            method,
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Bearer ${options.token}`,
              'User-Agent': 'runlane',
              'X-GitHub-Api-Version': API_VERSION,
              ...extra,
              ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(20_000),
          }),
        options.retry,
      );
    } catch {
      // The error text of the HTTP client is not passed on.
      throw new ProviderError('network', 'GitHub ist nicht erreichbar.');
    }
    if (response.ok) return response;
    const { status } = response;
    // A conditional request that found nothing new; only the caller that asked can handle it.
    if (status === 304 && 'If-None-Match' in extra) return response;
    const wait = rateLimitWaitMs(response, options.retry?.now?.());
    if (wait !== null) {
      throw new ProviderError('rate_limited', 'GitHub-Limit erreicht.', status, wait);
    }
    const detail = await errorText(response);
    const code =
      status === 401
        ? 'unauthorized'
        : status === 403
          ? 'forbidden'
          : status === 404
            ? 'not_found'
            : 'rejected';
    throw new ProviderError(code, `GitHub antwortet mit ${status}: ${detail}`, status);
  }

  async function errorText(response: Response): Promise<string> {
    try {
      const data = (await response.json()) as {
        message?: string;
        errors?: { message?: string; code?: string; field?: string }[];
      };
      const more = data.errors?.map((e) => e.message ?? `${e.field} ${e.code}`).join('; ');
      return [data.message, more].filter(Boolean).join(' – ').slice(0, 500);
    } catch {
      return 'ohne Meldung';
    }
  }

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await send(method, `${API}${path}`, body)).json() as Promise<T>;
  }

  const nextLink = (response: Response): string | null => {
    const next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1];
    return next?.startsWith(`${API}/`) ? next : null;
  };

  /**
   * Follows the `Link` header, but only within the API. A list longer than `MAX_PAGES` is an
   * error, never silently cut (issues use `syncIssues`, which can continue).
   */
  async function pages<T>(
    path: string,
    pick: (data: unknown) => T[],
    { allowTruncated = false } = {},
  ): Promise<T[]> {
    const items: T[] = [];
    let url: string | null = `${API}${path}${path.includes('?') ? '&' : '?'}per_page=100`;
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const response: Response = await send('GET', url);
      items.push(...pick(await response.json()));
      url = nextLink(response);
    }
    if (url && !allowTruncated) {
      throw new ProviderError(
        'rejected',
        `GitHub: Die Liste hat mehr als ${MAX_PAGES} Seiten und wird nicht vollständig geladen.`,
      );
    }
    return items;
  }

  const list = <T>(data: unknown) => data as T[];

  /** `null` if the file does not exist. */
  async function content(path: string): Promise<string | null> {
    try {
      const file = await call<{ content?: string; encoding?: string }>('GET', path);
      if (file.encoding !== 'base64' || file.content === undefined) return null;
      return Buffer.from(file.content, 'base64').toString('utf8');
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'not_found') return null;
      throw error;
    }
  }

  /** `null` if the token may not read this source of checks. */
  async function optional<T>(path: string): Promise<T | null> {
    try {
      return await call<T>('GET', path);
    } catch (error) {
      if (error instanceof ProviderError && ['forbidden', 'not_found'].includes(error.code)) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Issues, conditional and resumable. Oldest first, so that a pass cut at `MAX_PAGES` continues
   * at `nextPage` without skipping new issues. Pull requests are filtered out.
   * `since`: https://docs.github.com/en/rest/issues/issues#list-repository-issues
   * ETag: https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests-if-appropriate
   */
  async function syncIssues(
    repo: RepoRef,
    { state = 'open', since, page = 1, etag, maxPages = MAX_PAGES }: IssueSyncOptions = {},
  ): Promise<IssueSyncPage> {
    const query = new URLSearchParams({
      state,
      sort: 'created',
      direction: 'asc',
      per_page: '100',
    });
    if (since) query.set('since', since);
    let url = `${API}${repoPath(repo)}/issues?${query}&page=${page}`;
    const raw: RawIssue[] = [];
    let firstEtag: string | null = null;
    let nextPage: number | null = null;
    for (let n = 0; ; n++) {
      const first = n === 0 && page === 1;
      const conditional: Record<string, string> = first && etag ? { 'If-None-Match': etag } : {};
      const response = await send('GET', url, undefined, conditional);
      if (response.status === 304) {
        return {
          issues: [],
          notModified: true,
          etag: etag ?? null,
          truncated: false,
          nextPage: null,
          loaded: 0,
        };
      }
      if (first) firstEtag = response.headers.get('etag');
      raw.push(...((await response.json()) as RawIssue[]));
      const next = nextLink(response);
      if (!next) break;
      if (n + 1 >= maxPages) {
        nextPage = page + n + 1;
        break;
      }
      url = next;
    }
    return {
      // The issues endpoint also returns pull requests.
      issues: raw.filter((i) => !i.pull_request).map(toIssue),
      notModified: false,
      etag: firstEtag,
      truncated: nextPage !== null,
      nextPage,
      loaded: raw.length,
    };
  }

  const findPullRequest = async (repo: RepoRef, head: string) => {
    const query = new URLSearchParams({ state: 'open', head: `${repo.owner}:${head}` });
    const found = await call<RawPr[]>('GET', `${repoPath(repo)}/pulls?${query}`);
    return found[0] ? toPr(found[0]) : null;
  };

  return {
    id: 'github',

    async listRepos({ owner, includeArchived = false } = {}) {
      // A picker for the owner: a very long list may stay incomplete (DECISIONS E-xx).
      const all = (
        await pages('/user/repos?sort=pushed', list<RawRepo>, { allowTruncated: true })
      ).map(toRepo);
      return all.filter(
        (r) =>
          (includeArchived || !r.archived) &&
          (!owner || r.owner.toLowerCase() === owner.toLowerCase()),
      );
    },

    async getRepo(owner, name) {
      return toRepo(await call<RawRepo>('GET', repoPath({ owner, name })));
    },

    async createRepo({ name, private: isPrivate, description, owner, template }) {
      const base = { name: segment(name), private: isPrivate, description: description ?? '' };
      if (template) {
        const path = `${repoPath(template)}/generate`;
        return toRepo(await call<RawRepo>('POST', path, { ...base, ...(owner ? { owner } : {}) }));
      }
      let path = '/user/repos';
      if (owner) {
        const user = await call<{ login: string }>('GET', '/user');
        if (user.login.toLowerCase() !== owner.toLowerCase()) {
          path = `/orgs/${segment(owner)}/repos`;
        }
      }
      return toRepo(await call<RawRepo>('POST', path, base));
    },

    async listIssues(repo, { state = 'open' } = {}) {
      const all: IssueInfo[] = [];
      for (let page = 1; ;) {
        const result = await syncIssues(repo, { state, page });
        all.push(...result.issues);
        if (!result.truncated || result.nextPage === null) return all;
        page = result.nextPage;
      }
    },

    syncIssues,

    async listOpenPullRequests(repo) {
      return (await pages(`${repoPath(repo)}/pulls?state=open`, list<RawPr>)).map(toPr);
    },

    getReadme: (repo) => content(`${repoPath(repo)}/readme`),

    async getFile(repo, path) {
      const parts = path.split('/').filter(Boolean);
      if (parts.some((p) => p === '.' || p === '..')) return null;
      return content(`${repoPath(repo)}/contents/${parts.map(encodeURIComponent).join('/')}`);
    },

    async openPullRequest(repo, pr) {
      try {
        return toPr(await call<RawPr>('POST', `${repoPath(repo)}/pulls`, pr));
      } catch (error) {
        // 422 also means "there is one already" (a retried request).
        if (error instanceof ProviderError && error.status === 422) {
          const existing = await findPullRequest(repo, pr.head);
          if (existing) return existing;
        }
        throw error;
      }
    },

    findPullRequest,

    // https://docs.github.com/en/rest/pulls/pulls#list-pull-requests (`state`, `head=user:ref-name`, `sort`,
    // `direction`; a merged one has `merged_at`).
    async latestPullRequest(repo, head) {
      const query = new URLSearchParams({
        state: 'all',
        head: `${repo.owner}:${head}`,
        sort: 'created',
        direction: 'desc',
        per_page: '1',
      });
      const found = await call<RawPr[]>('GET', `${repoPath(repo)}/pulls?${query}`);
      return found[0] ? toPr(found[0]) : null;
    },

    async reviewImage(repo, sha, side) {
      const path =
        repoPath(repo) + '/contents/.runlane/' + side + '.png?ref=' + encodeURIComponent(sha);
      const file = await call<{ type: string; encoding: string; content?: string }>('GET', path);
      if (
        file.type !== 'file' ||
        file.encoding !== 'base64' ||
        !file.content ||
        file.content.length > 1500000
      )
        return null;
      const bytes = Buffer.from(file.content, 'base64');
      if (
        bytes.length < 33 ||
        bytes.length > 1048576 ||
        bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16000000
      )
        return null;
      return 'data:image/png;base64,' + bytes.toString('base64');
    },
    async pullFiles(repo, number) {
      const files = await pages(
        `${repoPath(repo)}/pulls/${number}/files`,
        list<{ filename: string; additions: number; deletions: number; patch?: string }>,
      );
      return files.map(({ filename, additions, deletions, patch }) => ({
        filename,
        additions,
        deletions,
        ...(patch ? { patch } : {}),
      }));
    },
    // https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request
    async mergePullRequest(repo, number, sha, method) {
      const result = await call<{ merged: boolean }>(
        'PUT',
        `${repoPath(repo)}/pulls/${number}/merge`,
        { sha, merge_method: method },
      );
      if (result.merged !== true)
        throw new ProviderError('rejected', 'GitHub hat den Merge nicht bestätigt.');
    },

    async updatePullRequest(repo, number, patch) {
      return toPr(await call<RawPr>('PATCH', `${repoPath(repo)}/pulls/${number}`, patch));
    },

    async getPullRequest(repo, number) {
      return toPr(await call<RawPr>('GET', `${repoPath(repo)}/pulls/${number}`));
    },

    // This is intentionally stricter than the UI rollup. A missing permission, truncated
    // list, foreign head, draft or skipped check cannot be evidence for unattended acceptance.
    async pullProof(repo, number) {
      const base = repoPath(repo);
      const ref = `${base}/pulls/${number}`;
      const before = await call<RawPr>('GET', ref);
      const sha = before.head.sha;
      const name = `${repo.owner}/${repo.name}`.toLowerCase();
      const matches = (pr: RawPr) =>
        pr.number === number &&
        pr.draft === false &&
        pr.head.repo?.full_name.toLowerCase() === name &&
        pr.base.repo?.full_name.toLowerCase() === name &&
        pr.head.sha === sha &&
        pr.base.ref === before.base.ref &&
        pr.base.sha === before.base.sha;
      if (!/^[a-f0-9]{40}$/.test(sha) || !matches(before) || !before.base.sha)
        throw new ProviderError('rejected', 'Stand des Pull Requests nicht belegt.');
      const checks = await call<{
        total_count: number;
        check_runs: Array<{
          name: string;
          head_sha: string;
          status: string;
          conclusion: string | null;
        }>;
      }>('GET', `${base}/commits/${sha}/check-runs?per_page=100`);
      const statuses = await call<{
        total_count: number;
        statuses: Array<{ context: string; state: string }>;
      }>('GET', `${base}/commits/${sha}/status?per_page=100`);
      const files = await pages(
        `${ref}/files`,
        list<{ filename: string; previous_filename?: string; status: string }>,
      );
      const last = await call<RawPr>('GET', ref);
      if (!matches(last))
        throw new ProviderError('rejected', 'Der Pull Request hat sich geändert.');
      const green =
        checks.total_count === checks.check_runs.length &&
        statuses.total_count === statuses.statuses.length &&
        checks.check_runs.every(
          (c) => c.status === 'completed' && c.conclusion === 'success' && c.head_sha === sha,
        ) &&
        statuses.statuses.every((s) => s.state === 'success');
      const complete =
        files.length === last.changed_files &&
        files.every((f) => f.status !== 'renamed' || f.previous_filename);
      return {
        pull: toPr(last),
        baseSha: before.base.sha,
        mergedSha: last.merged ? (last.merge_commit_sha ?? null) : null,
        paths: complete
          ? files.flatMap((f) =>
              f.previous_filename ? [f.filename, f.previous_filename] : [f.filename],
            )
          : null,
        checks: green
          ? [...checks.check_runs.map((c) => c.name), ...statuses.statuses.map((s) => s.context)]
          : null,
        // The REST merge API accepts an expected head, but cannot pin the target.
        protectedMerge: false,
      };
    },

    /**
     * Fine-grained tokens have no "Checks" permission in GitHub's list, so check runs may be
     * refused. Workflow runs (permission "Actions: read") and commit statuses ("Commit statuses:
     * read") fill the gap; a source the token may not read is skipped.
     */
    async listChecks(repo, ref) {
      const base = repoPath(repo);
      const sha = encodeURIComponent(ref);
      interface Run {
        name: string | null;
        status: string | null;
        conclusion: string | null;
        html_url: string | null;
      }
      interface CheckRun extends Run {
        id: number;
        app?: { slug?: string } | null;
        output?: { annotations_count?: number } | null;
      }
      const fromRun = (run: Run): CheckInfo => ({
        name: run.name ?? 'Check',
        state: runState(run.status, run.conclusion),
        url: run.html_url,
      });
      const checks: CheckInfo[] = [];
      const runs = await optional<{ check_runs: CheckRun[] }>(
        `${base}/commits/${sha}/check-runs?per_page=100`,
      );
      /**
       * GitHub reports a job it refused to start (failed payment, spending limit) as a failure; only
       * the annotation tells. https://docs.github.com/en/rest/checks/runs#list-check-run-annotations
       */
      const fromCheck = async (run: CheckRun): Promise<CheckInfo> => {
        const check = fromRun(run);
        if (
          check.state !== 'failure' ||
          run.app?.slug !== 'github-actions' ||
          run.output?.annotations_count !== 1
        )
          return check;
        const notes = await optional<{ path: string; message: string | null }[]>(
          `${base}/check-runs/${run.id}/annotations`,
        );
        const refused = notes?.some(
          (n) => n.path === '.github' && n.message?.startsWith('The job was not started because'),
        );
        if (!refused) return check;
        // A workflow can write any annotation, but only a job that never started has no steps.
        const job = await optional<{ steps?: unknown[] }>(`${base}/actions/jobs/${run.id}`);
        return job?.steps?.length === 0 ? { ...check, state: 'not_run' } : check;
      };
      if (runs) checks.push(...(await Promise.all(runs.check_runs.map(fromCheck))));
      else {
        const workflows = await optional<{ workflow_runs: Run[] }>(
          `${base}/actions/runs?head_sha=${sha}&per_page=100`,
        );
        checks.push(...(workflows?.workflow_runs.map(fromRun) ?? []));
      }
      const combined = await optional<{
        statuses: { context: string; state: string; target_url: string | null }[];
      }>(`${base}/commits/${sha}/status`);
      for (const s of combined?.statuses ?? []) {
        checks.push({
          name: s.context,
          state: s.state === 'success' ? 'success' : s.state === 'pending' ? 'pending' : 'failure',
          url: s.target_url,
        });
      }
      return checks;
    },

    async createIssue(repo, issue) {
      return toIssue(await call<RawIssue>('POST', `${repoPath(repo)}/issues`, issue));
    },

    async updateIssue(repo, number, patch) {
      return toIssue(await call<RawIssue>('PATCH', `${repoPath(repo)}/issues/${number}`, patch));
    },

    // https://docs.github.com/en/rest/issues/comments
    async listIssueComments(repo, number) {
      const path = `${repoPath(repo)}/issues/${number}/comments`;
      return (await pages(path, list<RawComment>)).map(toComment);
    },

    async commentIssue(repo, number, body) {
      const path = `${repoPath(repo)}/issues/${number}/comments`;
      return toComment(await call<RawComment>('POST', path, { body }));
    },

    verifyWebhook: (request) =>
      !!options.webhookSecret && verifyGithubSignature(options.webhookSecret, request),

    parseWebhook: parseGithubWebhook,

    cloneUrl: githubCloneUrl,
  };
}

/** Only says which pull requests to look at again; verify the signature first. */
export function parseGithubWebhook(request: WebhookRequest): ProviderEvent[] {
  const event = header(request, 'x-github-event');
  let payload: {
    repository?: { name?: string; owner?: { login?: string } };
    pull_request?: { number?: number };
    check_run?: { pull_requests?: { number?: number }[] };
    check_suite?: { pull_requests?: { number?: number }[] };
    issue?: { number?: number; pull_request?: unknown };
  };
  try {
    payload = JSON.parse(request.body.toString()) as typeof payload;
  } catch {
    return [];
  }
  const owner = payload?.repository?.owner?.login;
  const name = payload?.repository?.name;
  if (!owner || !name) return [];
  const repo = { owner, name };
  const numbers = (list: { number?: number }[] | undefined) =>
    (list ?? []).flatMap((p) => (typeof p.number === 'number' ? [p.number] : []));

  if (event === 'pull_request' || event === 'pull_request_review') {
    return [{ type: 'pull_request', repo, numbers: numbers([payload.pull_request ?? {}]) }];
  }
  if (event === 'check_run' || event === 'check_suite') {
    const list = (payload.check_run ?? payload.check_suite)?.pull_requests;
    return [{ type: 'checks', repo, numbers: numbers(list) }];
  }
  if (event === 'issues' || event === 'issue_comment') {
    // `issue_comment` is also sent for comments on pull requests.
    if (payload.issue?.pull_request) return [];
    return [{ type: 'issues', repo, numbers: numbers([payload.issue ?? {}]) }];
  }
  if (event === 'status' || event === 'workflow_run') {
    return [{ type: 'checks', repo, numbers: [] }];
  }
  return [];
}
