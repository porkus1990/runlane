import { result, type CheckResult } from './types.ts';
import { AppError } from '../errors.ts';
import { sentryProject, sentryProjectPath, sentryTarget, storedSentryTarget } from './sentry.ts';

import { selectedEndpoint, selectedTypes, selectedConfig } from './selected.ts';
export const workspaceTypes = [
  ...selectedTypes,
  'linear',
  'sentry',
  'n8n',
  'googledrive',
  'notion',
  'jira',
];

export function workspaceConfig(
  type: string,
  input: Record<string, unknown>,
): Record<string, string> {
  if (selectedTypes.includes(type)) return selectedConfig(type, input);
  if (type === 'sentry') return sentryTarget.parse(input);
  if (type !== 'jira' && type !== 'n8n') return {};
  // Credentials are only sent to a single tenant on the provider's cloud domain.
  const tenant = String(input['tenant'] ?? '')
    .trim()
    .toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(tenant))
    throw new AppError(400, 'connections.invalid_base_url', 'Ungültiger Mandant.');
  if (type === 'n8n') return { tenant };
  const email = String(input['email'] ?? '').trim();
  if (!/^[^\s@:]+@[^\s@:]+$/.test(email) || email.length > 254)
    throw new AppError(400, 'common.validation', 'Ungültige E-Mail-Adresse.');
  return { tenant, email };
}

/** Verify just the authenticated read needed for setup. Never fire a workflow on connect. */
export async function checkWorkspace(
  type: string,
  secret: string,
  config: Record<string, unknown>,
  fetcher: typeof fetch,
): Promise<CheckResult> {
  const sentry = type === 'sentry' ? storedSentryTarget(config) : undefined;
  const { tenant, email } = type === 'sentry' ? {} : workspaceConfig(type, config);
  let headers: Record<string, string> = {
    Authorization: 'Bearer ' + secret,
    Accept: 'application/json',
  };
  let url: string;
  let body: string | undefined;
  let selected;
  if (selectedTypes.includes(type)) {
    try {
      selected = selectedEndpoint(type, config, secret);
      url = selected.url + selected.probe;
      headers = { Accept: 'application/json', ...selected.headers };
    } catch {
      return result('invalid_token');
    }
  } else
    switch (type) {
      case 'linear':
        url = 'https://api.linear.app/graphql';
        headers['Authorization'] = secret;
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify({ query: 'query RunlaneViewer { viewer { id } }' });
        break;
      case 'sentry':
        if (!sentry) return result('unexpected');
        url = 'https://sentry.io/api/0' + sentryProjectPath(sentry);
        break;
      case 'googledrive':
        url = 'https://www.googleapis.com/drive/v3/about?fields=user(permissionId)';
        break;
      case 'notion':
        url = 'https://api.notion.com/v1/users/me';
        headers['Notion-Version'] = '2022-06-28';
        break;
      case 'jira':
        url = 'https://' + tenant + '.atlassian.net/rest/api/3/myself';
        headers['Authorization'] = 'Basic ' + Buffer.from(email + ':' + secret).toString('base64');
        break;
      case 'n8n':
        url = 'https://' + tenant + '.app.n8n.cloud/api/v1/workflows?limit=1';
        delete headers['Authorization'];
        headers['X-N8N-API-KEY'] = secret;
        break;
      default:
        return result('unexpected');
    }
  try {
    const res = await fetcher(url, {
      method: body ? 'POST' : 'GET',
      headers,
      ...(body ? { body } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return result(
        res.status === 401
          ? 'invalid_token'
          : res.status === 403
            ? 'forbidden'
            : res.status === 429
              ? 'rate_limited'
              : 'unexpected',
        { status: res.status },
      );
    }
    const data = (await res.json()) as {
      data?: { viewer?: { id?: string } };
      errors?: unknown[];
      user?: { permissionId?: string };
      id?: string;
      accountId?: string;
    };
    if (selected) return result(selected.valid(data) ? 'ok' : 'unexpected');
    const verified =
      type === 'linear'
        ? data.data?.viewer?.id && !data.errors?.length
        : sentry
          ? sentryProject.safeParse(data).data?.slug === sentry.sentryProject
          : type === 'n8n'
            ? Array.isArray(data.data)
            : type === 'googledrive'
              ? data.user?.permissionId
              : type === 'jira'
                ? data.accountId
                : data.id;
    return result(verified ? 'ok' : 'unexpected');
  } catch {
    return result('unreachable');
  }
}
