/**
 * Checks a GitLab token. GitLab tells the scopes of a token; `api` covers the REST API as well as
 * fetching and pushing over HTTPS.
 *
 * Sources (read 12.12.2026):
 * https://docs.gitlab.com/api/personal_access_tokens/#self-inform
 * https://docs.gitlab.com/user/profile/personal_access_tokens/
 * https://docs.gitlab.com/api/projects/#retrieve-a-project
 */
import { Abort, caller, guarded, type HostedCheckOptions } from './check-hosted.ts';
import { result, type CheckResult } from './types.ts';

export function checkGitlab(
  token: string,
  options: HostedCheckOptions,
  fetcher: typeof fetch,
): Promise<CheckResult> {
  const call = caller(`${options.baseUrl}/api/v4`, { 'PRIVATE-TOKEN': token }, fetcher);

  return guarded(async () => {
    const response = await call('/personal_access_tokens/self');
    if (!response.ok) throw new Abort(result('unexpected', { status: response.status }));
    const { scopes = [] } = (await response.json()) as { scopes?: string[] };
    if (!scopes.includes('api')) {
      const granted = scopes.includes('read_api') ? 'read' : 'none';
      return result('missing_permissions', {
        scopes,
        missing: [{ permission: 'api', needed: 'write', granted }],
      });
    }
    const { repository } = options;
    if (repository) {
      const project = await call(`/projects/${encodeURIComponent(repository)}`);
      if (project.status === 403 || project.status === 404) {
        return result('repository_not_found', { scopes, repository });
      }
      if (!project.ok) return result('unexpected', { status: project.status });
    }
    return result('ok', { scopes, ...(repository ? { repository } : {}) });
  });
}
