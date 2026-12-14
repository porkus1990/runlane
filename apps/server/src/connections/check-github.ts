/**
 * Checks a GitHub personal access token (PLAN 8.1). GitHub offers no endpoint that lists the rights
 * of a fine-grained token, so each right is probed on one repository:
 *
 * - read: a GET that needs exactly this permission,
 * - write: a POST with an empty body. It can never create anything (required fields are missing);
 *   403/404 means the permission is missing, 422 means only the body was rejected. GitHub does not
 *   document that permissions are checked before the body (DECISIONS.md D-51).
 *
 * Sources (read 12.12.2026):
 * https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
 * https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api
 * https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user
 */
import { result, type CheckResult, type MissingPermission } from './types.ts';

const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';

type Permission = MissingPermission['permission'];
type Access = 'granted' | 'missing' | 'not_testable';

/** Ends the check early. */
class Abort extends Error {
  result: CheckResult;
  constructor(outcome: CheckResult) {
    super(outcome.code);
    this.result = outcome;
  }
}

export interface GithubCheckOptions {
  /** `owner/name`; without it the first private repository of the token is used. */
  repository?: string;
  /** Also require Administration write (creating repositories). */
  createRepos?: boolean;
}

export async function checkGithub(
  token: string,
  options: GithubCheckOptions,
  fetcher: typeof fetch,
): Promise<CheckResult> {
  const call = async (path: string, method: 'GET' | 'POST' = 'GET') => {
    const response = await fetcher(`${API}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'werkbank',
        'X-GitHub-Api-Version': API_VERSION,
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(method === 'POST' ? { body: '{}' } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401) throw new Abort(result('invalid_token'));
    const limited =
      response.status === 429 ||
      (response.status === 403 &&
        (response.headers.get('x-ratelimit-remaining') === '0' ||
          response.headers.has('retry-after')));
    if (limited) throw new Abort(result('rate_limited'));
    return response;
  };

  const probe = async (path: string, method: 'GET' | 'POST'): Promise<Access> => {
    const { status } = await call(path, method);
    if (status === 403 || status === 404) return 'missing';
    // 409: empty repository. 422: only the deliberately empty body was rejected.
    if (status === 409 || (method === 'POST' && status === 422)) return 'granted';
    if (status >= 200 && status < 300) return 'granted';
    // 410: the feature (issues) is switched off in this repository.
    if (status === 410) return 'not_testable';
    throw new Abort(result('unexpected', { status }));
  };

  try {
    const user = await call('/user');
    if (!user.ok) throw new Abort(result('unexpected', { status: user.status }));
    const warnings: NonNullable<CheckResult['warnings']> = [];
    if (!token.startsWith('github_pat_')) warnings.push('classic_token');

    let repository = options.repository;
    let isPrivate = true;
    if (repository) {
      const response = await call(`/repos/${repository}`);
      if (response.status === 403 || response.status === 404) {
        return result('repository_not_found', { repository, warnings });
      }
      if (!response.ok) return result('unexpected', { status: response.status, warnings });
      isPrivate = ((await response.json()) as { private?: boolean }).private !== false;
    } else {
      const response = await call('/user/repos?per_page=100&sort=pushed');
      if (!response.ok) return result('unexpected', { status: response.status, warnings });
      const repos = (await response.json()) as { full_name: string; private: boolean }[];
      const chosen = repos.find((r) => r.private) ?? repos[0];
      if (!chosen) return result('no_repository', { warnings });
      repository = chosen.full_name;
      isPrivate = chosen.private;
    }
    // Reading a public repository needs no permission, so those probes prove little.
    if (!isPrivate) warnings.push('public_repository');

    const base = `/repos/${repository}`;
    const scopes: string[] = [];
    const missing: MissingPermission[] = [];

    if ((await probe(base, 'GET')) === 'granted') scopes.push('metadata:read');
    else missing.push({ permission: 'metadata', needed: 'read', granted: 'none' });

    const readWrite: [Permission, string, string][] = [
      ['contents', `${base}/commits?per_page=1`, `${base}/git/refs`],
      ['pull_requests', `${base}/pulls?per_page=1`, `${base}/pulls`],
      ['issues', `${base}/issues?per_page=1`, `${base}/issues`],
    ];
    for (const [permission, readPath, writePath] of readWrite) {
      const read = await probe(readPath, 'GET');
      if (read === 'not_testable') continue;
      const write = read === 'granted' ? await probe(writePath, 'POST') : 'missing';
      if (write === 'granted') scopes.push(`${permission}:write`);
      else if (write === 'missing') {
        const granted = read === 'granted' ? 'read' : 'none';
        if (granted === 'read') scopes.push(`${permission}:read`);
        missing.push({ permission, needed: 'write', granted });
      }
    }

    if (options.createRepos) {
      // POST /user/repos with an empty body cannot create a repository (`name` is required).
      if ((await probe('/user/repos', 'POST')) === 'granted') scopes.push('administration:write');
      else missing.push({ permission: 'administration', needed: 'write', granted: 'none' });
    }

    const code = missing.length > 0 ? 'missing_permissions' : 'ok';
    return result(code, { scopes, missing, repository, warnings });
  } catch (error) {
    if (error instanceof Abort) return error.result;
    // Network failures and unreadable answers; the error text is not passed on.
    return result('unreachable');
  }
}
