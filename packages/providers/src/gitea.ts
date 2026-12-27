/**
 * Gitea and Forgejo (API v1, identical for what is used here) with an access token.
 *
 * Sources (read 12.12.2026):
 * https://gitea.com/swagger.v1.json
 * https://codeberg.org/swagger.v1.json (Forgejo)
 * https://docs.gitea.com/development/api-usage (`Authorization: token …`, pagination)
 * https://docs.gitea.com/usage/webhooks (`X-Gitea-Signature`: hex HMAC-SHA256 of the raw body)
 * https://forgejo.org/docs/latest/user/webhooks/ (`X-Forgejo-Signature`)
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

export interface GiteaOptions {
  baseUrl: string;
  token: string;
  webhookSecret?: string;
  fetcher?: typeof fetch;
}

/** The server may cap this lower (`MAX_RESPONSE_ITEMS`); paging follows the `Link` header. */
const SIZE = 'limit=50';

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
  updated_at: string | null;
}

interface RawPr {
  number: number;
  state: 'open' | 'closed';
  title: string;
  merged?: boolean;
  head: { ref: string; sha: string; repo?: { full_name?: string } | null };
  base: { ref: string };
}

interface RawIssue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  labels: { id: number; name: string }[] | null;
  html_url: string;
}

const repoPath = (repo: RepoRef) => `/repos/${segment(repo.owner)}/${segment(repo.name)}`;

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
  language: r.language || null,
  pushed_at: r.updated_at,
});

const toIssue = (i: RawIssue): IssueInfo => ({
  number: i.number,
  title: i.title,
  body: i.body ?? '',
  state: i.state,
  labels: (i.labels ?? []).map((l) => l.name),
  url: i.html_url,
});

/** `CommitStatusState`; Gitea Actions report their jobs as commit statuses, too. */
const statusState = (state: string): CheckState =>
  state === 'pending'
    ? 'pending'
    : ['success', 'warning', 'skipped'].includes(state)
      ? 'success'
      : 'failure';

export function signGiteaWebhook(secret: string, body: Buffer | string): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

export function createGiteaProvider(options: GiteaOptions): GitProvider {
  const base = parseBaseUrl(options.baseUrl);
  const http = createHttp({
    label: 'Gitea',
    api: `${base}/api/v1`,
    headers: { Authorization: `token ${options.token}` },
    fetcher: options.fetcher ?? fetch,
  });

  const toPr = (repo: RepoRef, p: RawPr): PrInfo => ({
    number: p.number,
    // Built here: the server's own `html_url` follows its ROOT_URL, which may differ.
    url: pullRequestUrl('gitea', base, repo, p.number),
    state: p.merged ? 'merged' : p.state,
    title: p.title,
    head: p.head.ref,
    head_sha: p.head.sha,
    base: p.base.ref,
  });

  async function fileContent(repo: RepoRef, path: string): Promise<string | null> {
    const parts = filePath(path);
    if (!parts?.length) return null;
    const file = await http.find<{ content?: string; encoding?: string }>(
      `${repoPath(repo)}/contents/${parts.map(encodeURIComponent).join('/')}`,
    );
    if (file?.encoding !== 'base64' || file.content === undefined) return null;
    return Buffer.from(file.content, 'base64').toString('utf8');
  }

  /** The API has no filter for the source branch that both Gitea and Forgejo know. */
  async function findPullRequest(repo: RepoRef, head: string): Promise<PrInfo | null> {
    const open = await http.pages<RawPr>(`${repoPath(repo)}/pulls?state=open`, SIZE);
    const own = `${repo.owner}/${repo.name}`.toLowerCase();
    const found = open.find(
      (p) => p.head.ref === head && p.head.repo?.full_name?.toLowerCase() === own,
    );
    return found ? toPr(repo, found) : null;
  }

  /** Issues take label ids; unknown names are created. */
  async function labelIds(repo: RepoRef, names: string[]): Promise<number[]> {
    if (names.length === 0) return [];
    const known = await http.pages<{ id: number; name: string }>(`${repoPath(repo)}/labels`, SIZE);
    const ids: number[] = [];
    for (const name of names) {
      const found =
        known.find((l) => l.name === name) ??
        (await http.call<{ id: number; name: string }>('POST', `${repoPath(repo)}/labels`, {
          name,
          color: '#808080',
        }));
      ids.push(found.id);
    }
    return ids;
  }

  return {
    id: 'gitea',

    async listRepos({ owner, includeArchived = false } = {}) {
      const all = (await http.pages<RawRepo>('/user/repos', SIZE)).map(toRepo);
      return all.filter(
        (r) =>
          (includeArchived || !r.archived) &&
          (!owner || r.owner.toLowerCase() === owner.toLowerCase()),
      );
    },

    async getRepo(owner, name) {
      return toRepo(await http.call<RawRepo>('GET', repoPath({ owner, name })));
    },

    async createRepo({ name, private: isPrivate, description, owner, template }) {
      const fields = { name: segment(name), private: isPrivate, description: description ?? '' };
      if (template) {
        const user = owner ?? (await http.call<{ login: string }>('GET', '/user')).login;
        const body = { ...fields, owner: user, git_content: true };
        return toRepo(await http.call<RawRepo>('POST', `${repoPath(template)}/generate`, body));
      }
      let path = '/user/repos';
      if (owner) {
        const user = await http.call<{ login: string }>('GET', '/user');
        if (user.login.toLowerCase() !== owner.toLowerCase()) {
          path = `/orgs/${segment(owner)}/repos`;
        }
      }
      return toRepo(await http.call<RawRepo>('POST', path, fields));
    },

    async listIssues(repo, { state = 'open' } = {}) {
      const path = `${repoPath(repo)}/issues?type=issues&state=${state}`;
      return (await http.pages<RawIssue>(path, SIZE)).map(toIssue);
    },

    async getReadme(repo) {
      const root = await http.find<{ name: string; type: string }[]>(`${repoPath(repo)}/contents`);
      const readme = root?.find((f) => f.type === 'file' && /^readme(\.|$)/i.test(f.name));
      return readme ? fileContent(repo, readme.name) : null;
    },

    getFile: fileContent,

    async openPullRequest(repo, pr) {
      try {
        return toPr(repo, await http.call<RawPr>('POST', `${repoPath(repo)}/pulls`, pr));
      } catch (error) {
        // 409: there is one already (a retried request).
        if (error instanceof ProviderError && error.status === 409) {
          const existing = await findPullRequest(repo, pr.head);
          if (existing) return existing;
        }
        throw error;
      }
    },

    findPullRequest,

    // GET /repos/{owner}/{repo}/pulls with `state=all` (https://gitea.com/swagger.v1.json,
    // `repoListPullRequests`); there is no filter by branch.
    async latestPullRequest(repo, head) {
      const all = await http.pages<RawPr>(`${repoPath(repo)}/pulls?state=all`, SIZE);
      const own = `${repo.owner}/${repo.name}`.toLowerCase();
      const found = all
        .filter((p) => p.head.ref === head && p.head.repo?.full_name?.toLowerCase() === own)
        .sort((a, b) => b.number - a.number)[0];
      return found ? toPr(repo, found) : null;
    },

    async updatePullRequest(repo, number, patch) {
      const path = `${repoPath(repo)}/pulls/${number}`;
      return toPr(repo, await http.call<RawPr>('PATCH', path, patch));
    },

    async getPullRequest(repo, number) {
      return toPr(repo, await http.call<RawPr>('GET', `${repoPath(repo)}/pulls/${number}`));
    },

    async listChecks(repo, ref) {
      const path = `${repoPath(repo)}/commits/${encodeURIComponent(ref)}/status?${SIZE}`;
      const combined = await http.find<{
        statuses: { context: string; status: string; target_url: string | null }[] | null;
      }>(path);
      return (combined?.statuses ?? []).map((s) => ({
        name: s.context,
        state: statusState(s.status),
        url: s.target_url || null,
      }));
    },

    async createIssue(repo, { labels, ...issue }) {
      const body = { ...issue, ...(labels ? { labels: await labelIds(repo, labels) } : {}) };
      return toIssue(await http.call<RawIssue>('POST', `${repoPath(repo)}/issues`, body));
    },

    async updateIssue(repo, number, { labels, ...patch }) {
      const path = `${repoPath(repo)}/issues/${number}`;
      // Editing an issue cannot change its labels; they have their own endpoint.
      if (labels) {
        await http.send('PUT', `${path}/labels`, { labels: await labelIds(repo, labels) });
      }
      return toIssue(await http.call<RawIssue>('PATCH', path, patch));
    },

    async commentIssue(repo, number, body) {
      await http.send('POST', `${repoPath(repo)}/issues/${number}/comments`, { body });
    },

    verifyWebhook(request) {
      if (!options.webhookSecret) return false;
      const given =
        webhookHeader(request.headers, 'x-gitea-signature') ??
        webhookHeader(request.headers, 'x-forgejo-signature') ??
        '';
      return safeEqual(given, signGiteaWebhook(options.webhookSecret, request.body));
    },

    parseWebhook: parseGiteaWebhook,

    cloneUrl: (repo, token) => {
      const url = new URL(`${base}/${segment(repo.owner)}/${segment(repo.name)}.git`);
      if (token) {
        url.username = 'x-access-token';
        url.password = token;
      }
      return url.href;
    },
  };
}

/** Only says which pull requests to look at again; verify the signature first. */
export function parseGiteaWebhook(request: WebhookRequest): ProviderEvent[] {
  const event =
    webhookHeader(request.headers, 'x-gitea-event') ??
    webhookHeader(request.headers, 'x-forgejo-event') ??
    '';
  let payload: {
    repository?: { name?: string; owner?: { login?: string; username?: string } };
    pull_request?: { number?: number };
  };
  try {
    payload = JSON.parse(request.body.toString()) as typeof payload;
  } catch {
    return [];
  }
  const owner = payload?.repository?.owner?.login ?? payload?.repository?.owner?.username;
  const name = payload?.repository?.name;
  if (!owner || !name) return [];
  const repo = { owner, name };
  if (event.startsWith('pull_request')) {
    const number = payload.pull_request?.number;
    return [{ type: 'pull_request', repo, numbers: typeof number === 'number' ? [number] : [] }];
  }
  return event === 'status' ? [{ type: 'checks', repo, numbers: [] }] : [];
}
