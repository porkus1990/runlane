/** Shared by the Gitea and GitLab checks: requests only below the checked base address. */
import { result, type CheckResult } from './types.ts';

export interface HostedCheckOptions {
  /** Already validated with `parseBaseUrl`. */
  baseUrl: string;
  /** `owner/name`; needed to probe rights on a repository. */
  repository?: string;
}

/** Ends the check early. */
export class Abort extends Error {
  result: CheckResult;
  constructor(outcome: CheckResult) {
    super(outcome.code);
    this.result = outcome;
  }
}

export function caller(api: string, headers: Record<string, string>, fetcher: typeof fetch) {
  return async (path: string, method: 'GET' | 'POST' = 'GET') => {
    const response = await fetcher(`${api}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'werkbank',
        ...headers,
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(method === 'POST' ? { body: '{}' } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401) throw new Abort(result('invalid_token'));
    if (response.status === 429) throw new Abort(result('rate_limited'));
    if (response.status >= 300 && response.status < 400) {
      throw new Abort(result('unexpected', { status: response.status }));
    }
    return response;
  };
}

export async function guarded(check: () => Promise<CheckResult>): Promise<CheckResult> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof Abort) return error.result;
    // Network failures and unreadable answers; the error text is not passed on.
    return result('unreachable');
  }
}
