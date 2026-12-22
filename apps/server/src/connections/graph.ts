import * as oidc from 'openid-client';
import { GRAPH_SCOPES, type GraphTarget } from '@werkbank/shared';
import { AppError } from '../errors.ts';
import { createPkce } from './google.ts';

const GRAPH = 'https://graph.microsoft.com';
const LOGIN = 'https://login.microsoftonline.com';
type Tokens = oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers;

export const graphDenied = () =>
  new AppError(403, 'graph.scope', 'Die erforderliche Microsoft-Berechtigung fehlt.');
const wrongIdentity = () =>
  new AppError(403, 'graph.identity', 'Microsoft-Mandant oder Benutzer stimmt nicht überein.');
const unavailable = () =>
  new AppError(502, 'graph.unavailable', 'Microsoft meldet einen Fehler. Bitte erneut versuchen.');

function provider(target: GraphTarget, secret?: string, fetcher?: typeof fetch) {
  const tenant = `${LOGIN}/${target.tenant_id}`;
  const client = new oidc.Configuration(
    {
      issuer: `${tenant}/v2.0`,
      authorization_endpoint: `${tenant}/oauth2/v2.0/authorize`,
      token_endpoint: `${tenant}/oauth2/v2.0/token`,
      jwks_uri: `${tenant}/discovery/v2.0/keys`,
    },
    target.client_id,
    { id_token_signed_response_alg: 'RS256', ...(secret ? { client_secret: secret } : {}) },
    secret ? oidc.ClientSecretPost(secret) : oidc.None(),
  );
  oidc.enableNonRepudiationChecks(client);
  client.timeout = 20;
  if (fetcher)
    client[oidc.customFetch] = async (url, options) => {
      const response = await fetcher(url, { ...options, redirect: 'error' });
      if (response.status === 429) throw await rateLimit(response);
      return response;
    };
  return client;
}

function requestScope(scopes: readonly string[]) {
  return ['openid', 'offline_access', ...['User.Read', ...scopes].map((s) => `${GRAPH}/${s}`)].join(
    ' ',
  );
}

export interface GraphAuthorization {
  state: string;
  nonce: string;
  verifier: string;
  scopes: string[];
  revision: string;
  redirectUri: string;
}

export function startGraph(
  target: GraphTarget,
  scopes: string[],
  revision: string,
  redirectUri: string,
) {
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const { verifier, challenge } = createPkce();
  const url = oidc.buildAuthorizationUrl(provider(target), {
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: requestScope(scopes),
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  return { url: url.href, grant: { state, nonce, verifier, scopes, revision, redirectUri } };
}

async function rateLimit(response: Response) {
  const retryAfter = response.headers.get('retry-after');
  const seconds = retryAfter && /^\d{1,8}$/.test(retryAfter) ? Number(retryAfter) : undefined;
  await response.body?.cancel();
  return new AppError(429, 'graph.rate_limited', 'Microsoft begrenzt die Anfragen.', {
    retryAfter: seconds,
  });
}

async function tokenRequest(run: () => Promise<Tokens>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof oidc.ClientError && error.cause instanceof AppError) throw error.cause;
    if (error instanceof oidc.ResponseBodyError) {
      if (
        error.error === 'invalid_grant' ||
        error.error === 'interaction_required' ||
        error.error === 'consent_required'
      ) {
        throw new AppError(
          401,
          'graph.expired',
          'Microsoft-Zustimmung ist abgelaufen. Bitte erneut verbinden.',
        );
      }
      if (error.error === 'invalid_scope') throw graphDenied();
    }
    if (error instanceof oidc.ClientError && error.code === 'OAUTH_JWT_CLAIM_COMPARISON_FAILED')
      throw wrongIdentity();
    throw unavailable();
  }
}

function identity(tokens: Tokens, { tenant_id, user_id }: GraphTarget, required = false) {
  const claims = tokens.claims();
  if ((claims || required) && (claims?.['tid'] !== tenant_id || claims?.['oid'] !== user_id)) {
    throw wrongIdentity();
  }
}

async function graphGet(path: string, accessToken: string, fetcher: typeof fetch) {
  let response: Response;
  try {
    response = await fetcher(`${GRAPH}/v1.0${path}`, {
      headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw unavailable();
  }
  if (response.status === 429) throw await rateLimit(response);
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401)
      throw new AppError(
        401,
        'graph.expired',
        'Microsoft lehnt die Anmeldung ab. Bitte erneut verbinden.',
      );
    if (response.status === 403 || response.status === 404) throw graphDenied();
    throw unavailable();
  }
  return response.json().catch(() => {
    throw unavailable();
  }) as Promise<unknown>;
}

const scopesOf = (tokens: Tokens) =>
  new Set(
    tokens.scope
      ?.split(/\s+/)
      .filter(Boolean)
      .map((scope) => scope.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//, '')),
  );

async function verifiedGrant(target: GraphTarget, tokens: Tokens, fetcher: typeof fetch) {
  const scopes = scopesOf(tokens);
  if (!scopes.has('user.read')) throw graphDenied();
  const me = await graphGet('/me?$select=id', tokens.access_token, fetcher);
  if (!me || typeof me !== 'object' || !('id' in me) || me.id !== target.user_id)
    throw wrongIdentity();
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    scopes: Object.values(GRAPH_SCOPES[target.service]).filter((scope) =>
      scopes.has(scope.toLowerCase()),
    ),
  };
}

export async function exchangeGraph(
  target: GraphTarget,
  secret: string,
  grant: GraphAuthorization,
  code: string,
  fetcher: typeof fetch,
) {
  const client = provider(target, secret, fetcher);
  const url = new URL(grant.redirectUri);
  url.search = new URLSearchParams({ code, state: grant.state }).toString();
  const tokens = await tokenRequest(() =>
    oidc.authorizationCodeGrant(client, url, {
      pkceCodeVerifier: grant.verifier,
      expectedNonce: grant.nonce,
      expectedState: grant.state,
      idTokenExpected: true,
    }),
  );
  identity(tokens, target, true);
  const result = await verifiedGrant(target, tokens, fetcher);
  if (target.service === 'sharepoint' && result.scopes.includes('Sites.Selected')) {
    const drive = await graphGet(
      `/drives/${encodeURIComponent(target.drive_id)}?$select=id,webUrl,sharepointIds`,
      tokens.access_token,
      fetcher,
    );
    // Graph exposes the site collection and web IDs separately on the drive.
    const expected = target.site_id.toLowerCase().split(',');
    const { id, webUrl, sharepointIds } = (drive ?? {}) as {
      id?: unknown;
      webUrl?: unknown;
      sharepointIds?: Record<string, unknown>;
    };
    if (id !== target.drive_id || typeof webUrl !== 'string' || !URL.canParse(webUrl))
      throw graphDenied();
    const url = new URL(webUrl);
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      [url.hostname, sharepointIds?.['siteId'], sharepointIds?.['webId']]
        .join(',')
        .toLowerCase() !== expected.join(',')
    )
      throw graphDenied();
  }
  return result;
}

export async function refreshGraph(
  target: GraphTarget,
  secret: string,
  refreshToken: string,
  scopes: readonly string[],
  fetcher: typeof fetch,
) {
  const client = provider(target, secret, fetcher);
  const tokens = await tokenRequest(() =>
    oidc.refreshTokenGrant(client, refreshToken, {
      scope: requestScope(scopes),
    }),
  );
  identity(tokens, target);
  return verifiedGrant(target, tokens, fetcher);
}
