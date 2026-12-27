/**
 * GitLab (REST API v4) with a personal, project or group access token with the `api` scope.
 *
 * Sources (read 12.12.2026):
 * https://docs.gitlab.com/api/rest/ (namespaced paths, pagination with the `Link` header)
 * https://docs.gitlab.com/api/rest/authentication/ (`PRIVATE-TOKEN`)
 * https://docs.gitlab.com/api/projects/
 * https://docs.gitlab.com/api/namespaces/
 * https://docs.gitlab.com/api/merge_requests/
 * https://docs.gitlab.com/api/issues/
 * https://docs.gitlab.com/api/notes/
 * https://docs.gitlab.com/api/repository_files/
 * https://docs.gitlab.com/api/repositories/
 * https://docs.gitlab.com/api/commits/#commit-status
 * https://docs.gitlab.com/user/project/integrations/webhooks/ (signing token, `X-Gitlab-Token`)
 * https://docs.gitlab.com/user/project/integrations/webhook_events/
 */
import { createHmac } from 'node:crypto';
import { parseBaseUrl, pullRequestUrl } from './base-url.ts';
import { createHttp, filePath, safeEqual, segment, webhookHeader } from './http.ts';
import {
  ProviderError,
  type CheckState,
  type GitProvider,
  type IssueInfo,
  type PrInfo,
  type ProviderEvent,
  type RepoInfo,
  type RepoRef,
  type WebhookRequest,
} from './types.ts';

export interface GitlabOptions {
  baseUrl: string;
  token: string;
  /** A signing token (`whsec_…`, GitLab 19.0+) or a secret token sent as `X-Gitlab-Token`. */
  webhookSecret?: string;
  fetcher?: typeof fetch;
}

const SIZE = 'per_page=100';
/** Signed deliveries older than this are refused (replay). */
const MAX_AGE_S = 5 * 60;

interface RawProject {
  path: string;
  path_with_namespace: string;
  description: string | null;
  visibility?: string;
  archived?: boolean;
  default_branch: string | null;
  http_url_to_repo: string;
  web_url: string;
  last_activity_at: string | null;
}

interface RawMr {
  iid: number;
  state: 'opened' | 'closed' | 'merged' | 'locked';
  title: string;
  source_branch: string;
  target_branch: string;
  sha: string | null;
  source_project_id?: number;
  target_project_id?: number;
}

interface RawIssue {
  iid: number;
  title: string;
  description: string | null;
  state: 'opened' | 'closed';
  labels: string[];
  web_url: string;
}

/** `group/sub/name`, checked part by part. */
function fullPath(repo: RepoRef): string {
  return [...repo.owner.split('/'), repo.name].map(segment).join('/');
}

const projectPath = (repo: RepoRef) => `/projects/${encodeURIComponent(fullPath(repo))}`;

const toRepo = (p: RawProject): RepoInfo => ({
  owner: p.path_with_namespace.slice(0, p.path_with_namespace.lastIndexOf('/')),
  name: p.path,
  full_name: p.path_with_namespace,
  description: p.description ?? '',
  private: p.visibility !== 'public',
  archived: p.archived ?? false,
  default_branch: p.default_branch ?? 'main',
  clone_url: p.http_url_to_repo,
  html_url: p.web_url,
  language: null,
  pushed_at: p.last_activity_at,
});

const toIssue = (i: RawIssue): IssueInfo => ({
  number: i.iid,
  title: i.title,
  body: i.description ?? '',
  state: i.state === 'opened' ? 'open' : 'closed',
  labels: i.labels,
  url: i.web_url,
});

function statusState(status: string, allowFailure: boolean): CheckState {
  if (status === 'success' || status === 'skipped') return 'success';
  if (status === 'failed' || status === 'canceled') return allowFailure ? 'success' : 'failure';
  // A manual job nobody has to start does not hold up the merge request.
  if (status === 'manual' && allowFailure) return 'success';
  return 'pending';
}

function signingKey(secret: string): Buffer {
  return Buffer.from(secret.slice('whsec_'.length), 'base64');
}

export function signGitlabWebhook(
  signingToken: string,
  id: string,
  timestamp: string,
  body: Buffer | string,
): string {
  const hmac = createHmac('sha256', signingKey(signingToken)).update(`${id}.${timestamp}.`);
  return `v1,${hmac.update(body).digest('base64')}`;
}

export function verifyGitlabSignature(secret: string, request: WebhookRequest): boolean {
  const header = (name: string) => webhookHeader(request.headers, name) ?? '';
  if (!secret.startsWith('whsec_')) return safeEqual(header('x-gitlab-token'), secret);
  const id = header('webhook-id');
  const timestamp = header('webhook-timestamp');
  if (!id || !(Math.abs(Date.now() / 1000 - Number(timestamp)) <= MAX_AGE_S)) return false;
  const expected = signGitlabWebhook(secret, id, timestamp, request.body);
  return header('webhook-signature')
    .split(' ')
    .some((given) => safeEqual(given, expected));
}

export function createGitlabProvider(options: GitlabOptions): GitProvider {
  const base = parseBaseUrl(options.baseUrl);
  const http = createHttp({
    label: 'GitLab',
    api: `${base}/api/v4`,
    headers: { 'PRIVATE-TOKEN': options.token },
    fetcher: options.fetcher ?? fetch,
  });

  const toPr = (repo: RepoRef, m: RawMr): PrInfo => ({
    number: m.iid,
    url: pullRequestUrl('gitlab', base, repo, m.iid),
    state: m.state === 'merged' || m.state === 'closed' ? m.state : 'open',
    title: m.title,
    head: m.source_branch,
    head_sha: m.sha ?? '',
    base: m.target_branch,
  });

  async function fileContent(repo: RepoRef, path: string): Promise<string | null> {
    const parts = filePath(path);
    if (!parts?.length) return null;
    const file = await http.find<{ content?: string; encoding?: string }>(
      `${projectPath(repo)}/repository/files/${encodeURIComponent(parts.join('/'))}?ref=HEAD`,
    );
    if (file?.encoding !== 'base64' || file.content === undefined) return null;
    return Buffer.from(file.content, 'base64').toString('utf8');
  }

  async function findPullRequest(repo: RepoRef, head: string): Promise<PrInfo | null> {
    const query = new URLSearchParams({ state: 'opened', source_branch: head });
    const found = await http.call<RawMr[]>('GET', `${projectPath(repo)}/merge_requests?${query}`);
    // Not one from a fork with a branch of the same name.
    const own = found.find((m) => m.source_project_id === m.target_project_id);
    return own ? toPr(repo, own) : null;
  }

  const issueBody = (issue: { title?: string; body?: string; labels?: string[] }) => ({
    ...(issue.title === undefined ? {} : { title: issue.title }),
    ...(issue.body === undefined ? {} : { description: issue.body }),
    ...(issue.labels === undefined ? {} : { labels: issue.labels.join(',') }),
  });

  return {
    id: 'gitlab',

    async listRepos({ owner, includeArchived = false } = {}) {
      const all = await http.pages<RawProject>(
        '/projects?membership=true&order_by=last_activity_at',
        SIZE,
      );
      return all
        .map(toRepo)
        .filter(
          (r) =>
            (includeArchived || !r.archived) &&
            (!owner || r.owner.toLowerCase() === owner.toLowerCase()),
        );
    },

    async getRepo(owner, name) {
      return toRepo(await http.call<RawProject>('GET', projectPath({ owner, name })));
    },

    async createRepo({ name, private: isPrivate, description, owner, template }) {
      // Project templates are a paid feature and need instance settings.
      if (template) {
        throw new ProviderError('unsupported', 'Vorlagen werden für GitLab nicht unterstützt.');
      }
      const namespace = owner
        ? await http.call<{ id: number }>(
            'GET',
            `/namespaces/${encodeURIComponent(owner.split('/').map(segment).join('/'))}`,
          )
        : null;
      const body = {
        name: segment(name),
        path: name,
        visibility: isPrivate ? 'private' : 'public',
        description: description ?? '',
        ...(namespace ? { namespace_id: namespace.id } : {}),
      };
      return toRepo(await http.call<RawProject>('POST', '/projects', body));
    },

    async listIssues(repo, { state = 'open' } = {}) {
      const filter = state === 'all' ? '' : `?state=${state === 'open' ? 'opened' : 'closed'}`;
      return (await http.pages<RawIssue>(`${projectPath(repo)}/issues${filter}`, SIZE)).map(
        toIssue,
      );
    },

    async getReadme(repo) {
      const root = await http.find<{ name: string; type: string }[]>(
        `${projectPath(repo)}/repository/tree?${SIZE}`,
      );
      const readme = root?.find((f) => f.type === 'blob' && /^readme(\.|$)/i.test(f.name));
      return readme ? fileContent(repo, readme.name) : null;
    },

    getFile: fileContent,

    async openPullRequest(repo, pr) {
      try {
        const body = {
          source_branch: pr.head,
          target_branch: pr.base,
          title: pr.title,
          description: pr.body,
        };
        const path = `${projectPath(repo)}/merge_requests`;
        return toPr(repo, await http.call<RawMr>('POST', path, body));
      } catch (error) {
        // There may be one already (a retried request).
        if (error instanceof ProviderError && error.status === 409) {
          const existing = await findPullRequest(repo, pr.head);
          if (existing) return existing;
        }
        throw error;
      }
    },

    findPullRequest,

    // https://docs.gitlab.com/api/merge_requests/#list-project-merge-requests (`state`, `source_branch`,
    // `order_by`, `sort`).
    async latestPullRequest(repo, head) {
      const query = new URLSearchParams({
        state: 'all',
        source_branch: head,
        order_by: 'created_at',
        sort: 'desc',
      });
      const found = await http.call<RawMr[]>('GET', `${projectPath(repo)}/merge_requests?${query}`);
      const own = found.find((m) => m.source_project_id === m.target_project_id);
      return own ? toPr(repo, own) : null;
    },

    async updatePullRequest(repo, number, { title, body }) {
      const patch = issueBody({
        ...(title === undefined ? {} : { title }),
        ...(body === undefined ? {} : { body }),
      });
      const path = `${projectPath(repo)}/merge_requests/${number}`;
      return toPr(repo, await http.call<RawMr>('PUT', path, patch));
    },

    async getPullRequest(repo, number) {
      const path = `${projectPath(repo)}/merge_requests/${number}`;
      return toPr(repo, await http.call<RawMr>('GET', path));
    },

    async listChecks(repo, ref) {
      if (!ref) return [];
      const path = `${projectPath(repo)}/repository/commits/${encodeURIComponent(ref)}/statuses`;
      let statuses: {
        name: string;
        status: string;
        allow_failure?: boolean;
        target_url: string | null;
      }[];
      try {
        statuses = await http.pages(path, SIZE);
      } catch (error) {
        // CI switched off, or the token may not see it.
        if (error instanceof ProviderError && ['forbidden', 'not_found'].includes(error.code)) {
          return [];
        }
        throw error;
      }
      return statuses.map((s) => ({
        name: s.name,
        state: statusState(s.status, s.allow_failure ?? false),
        url: s.target_url || null,
      }));
    },

    async createIssue(repo, issue) {
      const path = `${projectPath(repo)}/issues`;
      return toIssue(await http.call<RawIssue>('POST', path, issueBody(issue)));
    },

    async updateIssue(repo, number, { state, ...patch }) {
      const body = {
        ...issueBody(patch),
        ...(state ? { state_event: state === 'closed' ? 'close' : 'reopen' } : {}),
      };
      const path = `${projectPath(repo)}/issues/${number}`;
      return toIssue(await http.call<RawIssue>('PUT', path, body));
    },

    async commentIssue(repo, number, body) {
      await http.send('POST', `${projectPath(repo)}/issues/${number}/notes`, { body });
    },

    verifyWebhook: (request) =>
      !!options.webhookSecret && verifyGitlabSignature(options.webhookSecret, request),

    parseWebhook: parseGitlabWebhook,

    cloneUrl: (repo, token) => {
      const url = new URL(`${base}/${fullPath(repo)}.git`);
      if (token) {
        // GitLab accepts any non-empty user name with a token as password.
        url.username = 'oauth2';
        url.password = token;
      }
      return url.href;
    },
  };
}

/** Only says which merge requests to look at again; verify the delivery first. */
export function parseGitlabWebhook(request: WebhookRequest): ProviderEvent[] {
  let payload: {
    object_kind?: string;
    project?: { path_with_namespace?: string };
    object_attributes?: { iid?: number };
    merge_request?: { iid?: number } | null;
  };
  try {
    payload = JSON.parse(request.body.toString()) as typeof payload;
  } catch {
    return [];
  }
  const path = payload?.project?.path_with_namespace;
  const slash = path?.lastIndexOf('/') ?? -1;
  if (!path || slash < 1) return [];
  const repo = { owner: path.slice(0, slash), name: path.slice(slash + 1) };
  const numbers = (iid: number | undefined) => (typeof iid === 'number' ? [iid] : []);
  if (payload.object_kind === 'merge_request') {
    return [{ type: 'pull_request', repo, numbers: numbers(payload.object_attributes?.iid) }];
  }
  if (payload.object_kind === 'pipeline') {
    return [{ type: 'checks', repo, numbers: numbers(payload.merge_request?.iid) }];
  }
  return [];
}
