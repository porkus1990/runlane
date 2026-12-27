/**
 * In-memory provider for tests (PLAN 14): pull requests, checks, issues and files live in plain
 * objects; `merge`, `close` and `setChecks` play the part of the host.
 */
import { signWebhook, parseGithubWebhook, verifyGithubSignature } from './github.ts';
import {
  ProviderError,
  type CheckInfo,
  type GitProvider,
  type IssueComment,
  type IssueInfo,
  type NewPullRequest,
  type PrInfo,
  type RepoInfo,
  type RepoRef,
} from './types.ts';

export interface FakePr extends PrInfo {
  repo: string;
  body: string;
}

export interface FakeGitProvider extends GitProvider {
  repos: Map<string, RepoInfo>;
  pulls: FakePr[];
  issues: (IssueInfo & { repo: string; updated_at: string; comments: IssueComment[] })[];
  files: Map<string, string>;
  addRepo(repo: RepoRef, patch?: Partial<RepoInfo>): RepoInfo;
  merge(number: number): void;
  close(number: number): void;
  setChecks(ref: string, checks: CheckInfo[]): void;
  /** Headers of a delivery signed like GitHub does. */
  sign(event: string, body: string): Record<string, string>;
}

const key = (repo: RepoRef) => `${repo.owner}/${repo.name}`.toLowerCase();

export function createFakeProvider({
  webhookSecret = 'fake-webhook-secret',
} = {}): FakeGitProvider {
  const repos = new Map<string, RepoInfo>();
  const pulls: FakePr[] = [];
  const issues: FakeGitProvider['issues'] = [];
  const files = new Map<string, string>();
  const checks = new Map<string, CheckInfo[]>();

  const now = () => new Date().toISOString();
  let commentId = 0;

  const missing = () => new ProviderError('not_found', 'Nicht gefunden.', 404);

  const addRepo = (repo: RepoRef, patch: Partial<RepoInfo> = {}): RepoInfo => {
    const info: RepoInfo = {
      ...repo,
      full_name: `${repo.owner}/${repo.name}`,
      description: '',
      private: true,
      archived: false,
      default_branch: 'main',
      clone_url: `https://example.org/${repo.owner}/${repo.name}.git`,
      html_url: `https://example.org/${repo.owner}/${repo.name}`,
      language: null,
      pushed_at: null,
      ...patch,
    };
    repos.set(key(repo), info);
    return info;
  };

  const pull = (repo: RepoRef, number: number) => {
    const found = pulls.find((p) => p.repo === key(repo) && p.number === number);
    if (!found) throw missing();
    return found;
  };
  const issue = (repo: RepoRef, number: number) => {
    const found = issues.find((i) => i.repo === key(repo) && i.number === number);
    if (!found) throw missing();
    return found;
  };
  const info = ({ repo: _repo, body: _body, ...pr }: FakePr): PrInfo => ({ ...pr });

  const setState = (number: number, state: PrInfo['state']) => {
    const found = pulls.find((p) => p.number === number);
    if (!found) throw missing();
    found.state = state;
  };

  return {
    id: 'github',
    repos,
    pulls,
    issues,
    files,
    addRepo,
    merge: (number) => setState(number, 'merged'),
    close: (number) => setState(number, 'closed'),
    setChecks: (ref, list) => void checks.set(ref, list),
    sign: (event, body) => ({
      'x-github-event': event,
      'x-hub-signature-256': signWebhook(webhookSecret, body),
      'content-type': 'application/json',
    }),

    listRepos: async () => [...repos.values()],
    async getRepo(owner, name) {
      const found = repos.get(key({ owner, name }));
      if (!found) throw missing();
      return found;
    },
    createRepo: async ({ name, owner = 'me', private: isPrivate, description = '' }) =>
      addRepo({ owner, name }, { private: isPrivate, description }),
    listIssues: async (repo, { state = 'open' } = {}) =>
      issues
        .filter((i) => i.repo === key(repo) && (state === 'all' || i.state === state))
        .map((i) => ({ ...i })),
    listOpenPullRequests: async (repo) =>
      pulls.filter((p) => p.repo === key(repo) && p.state === 'open').map(info),
    getReadme: async (repo) => files.get(`${key(repo)}:README.md`) ?? null,
    getFile: async (repo, path) => files.get(`${key(repo)}:${path}`) ?? null,

    async openPullRequest(repo: RepoRef, { head, base, title, body }: NewPullRequest) {
      const number = pulls.length + 1;
      const pr: FakePr = {
        repo: key(repo),
        number,
        url: `https://example.org/${repo.owner}/${repo.name}/pull/${number}`,
        state: 'open',
        title,
        body,
        head,
        head_sha: `sha-${number}`,
        base,
      };
      pulls.push(pr);
      return info(pr);
    },
    async findPullRequest(repo, head) {
      const found = pulls.find(
        (p) => p.repo === key(repo) && p.head === head && p.state === 'open',
      );
      return found ? info(found) : null;
    },
    async latestPullRequest(repo, head) {
      const found = pulls.findLast((p) => p.repo === key(repo) && p.head === head);
      return found ? info(found) : null;
    },
    async updatePullRequest(repo, number, patch) {
      return info(Object.assign(pull(repo, number), patch));
    },
    getPullRequest: async (repo, number) => info(pull(repo, number)),
    listChecks: async (_repo, ref) => checks.get(ref) ?? [],

    async createIssue(repo, input) {
      const created = {
        repo: key(repo),
        number: issues.length + 1,
        title: input.title,
        body: input.body ?? '',
        state: 'open' as const,
        labels: input.labels ?? [],
        url: `https://example.org/${key(repo)}/issues/${issues.length + 1}`,
        updated_at: now(),
        comments: [],
      };
      issues.push(created);
      return created;
    },
    updateIssue: async (repo, number, patch) => ({
      ...Object.assign(issue(repo, number), patch, { updated_at: now() }),
    }),
    listIssueComments: async (repo, number) => [...issue(repo, number).comments],
    async commentIssue(repo, number, body) {
      const found = issue(repo, number);
      const comment = { id: ++commentId, body, author: 'runlane', created_at: now() };
      found.comments.push(comment);
      found.updated_at = now();
      return comment;
    },

    verifyWebhook: (request) => verifyGithubSignature(webhookSecret, request),
    parseWebhook: parseGithubWebhook,
    cloneUrl: (repo) => `https://example.org/${repo.owner}/${repo.name}.git`,
  };
}
