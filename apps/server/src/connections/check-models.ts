/**
 * Check model-list access without generating a response.
 * https://developers.openai.com/api/reference/resources/models/methods/list
 * Source (read 12.12.2026): https://platform.claude.com/docs/en/api/models/list
 */
import { result, type CheckResult } from './types.ts';

const URL = 'https://api.anthropic.com/v1/models?limit=1';
const API_VERSION = '2026-10-21';

export async function checkModels(
  provider: 'anthropic' | 'openai',
  apiKey: string,
  fetcher: typeof fetch,
): Promise<CheckResult> {
  let status: number;
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
    if (provider === 'anthropic') headers['anthropic-version'] = API_VERSION;
    const response = await fetcher(
      provider === 'openai' ? 'https://api.openai.com/v1/models' : URL,
      {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      },
    );
    status = response.status;
  } catch {
    return result('unreachable');
  }
  if (status === 200) return result('ok', { scopes: ['models:read'] });
  if (status === 401) return result('invalid_token');
  if (status === 403) return result('forbidden');
  if (status === 429) return result('rate_limited');
  return result('unexpected', { status });
}
