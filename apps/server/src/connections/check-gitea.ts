/**
 * Checks a Gitea or Forgejo access token. There is no endpoint that lists its scopes, so they are
 * probed: reads with GET, writes with a POST with an empty body, which cannot create anything
 * because required fields are missing (403 means the scope is missing, 422 that only the body was
 * rejected; DECISIONS.md D-203).
 *
 * Sources (read 12.12.2026):
 * https://gitea.com/swagger.v1.json
 * https://docs.gitea.com/development/oauth2-provider (scopes)
 * https://docs.gitea.com/development/api-usage
 */
import { Abort, caller, guarded, type HostedCheckOptions } from './check-hosted.ts';
import { result, type CheckResult, type MissingPermission } from './types.ts';

export function checkGitea(
  token: string,
  options: HostedCheckOptions,
  fetcher: typeof fetch,
): Promise<CheckResult> {
  const call = caller(`${options.baseUrl}/api/v1`, { Authorization: `token ${token}` }, fetcher);

  return guarded(async () => {
    const scopes: string[] = [];
    const missing: MissingPermission[] = [];
    const user = await call('/user');
    if (user.status === 403) {
      missing.push({ permission: 'user', needed: 'read', granted: 'none' });
    } else if (!user.ok) throw new Abort(result('unexpected', { status: user.status }));
    else scopes.push('user:read');

    let repository = options.repository;
    if (!repository) {
      const response = await call('/user/repos?limit=50');
      if (response.ok) {
        const repos = (await response.json()) as { full_name: string }[];
        repository = repos[0]?.full_name;
      }
      if (!repository) {
        return result(missing.length > 0 ? 'missing_permissions' : 'no_repository', {
          scopes,
          missing,
        });
      }
    }

    const base = `/repos/${repository}`;
    const found = await call(base);
    if (found.status === 404) return result('repository_not_found', { repository });
    if (found.status === 403) {
      missing.push({ permission: 'repository', needed: 'write', granted: 'none' });
      return result('missing_permissions', { scopes, missing, repository });
    }
    if (!found.ok) return result('unexpected', { status: found.status });

    const probes = [
      ['repository', `${base}/branches`],
      ['issue', `${base}/issues`],
    ] as const;
    for (const [permission, path] of probes) {
      const { status } = await call(path, 'POST');
      // 409: empty repository; 422: only the deliberately empty body was rejected.
      if (status === 422 || status === 409) scopes.push(`${permission}:write`);
      else if (status === 403 || status === 404 || status === 423) {
        const read = await call(permission === 'issue' ? `${base}/issues?limit=1` : base);
        const granted = read.ok ? 'read' : 'none';
        if (read.ok) scopes.push(`${permission}:read`);
        missing.push({ permission, needed: 'write', granted });
      } else throw new Abort(result('unexpected', { status }));
    }
    const code = missing.length > 0 ? 'missing_permissions' : 'ok';
    return result(code, { scopes, missing, repository });
  });
}
