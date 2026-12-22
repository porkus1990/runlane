/**
 * Google OAuth 2.0 with the user's own client (PLAN 8.3), as a "web application" client with PKCE.
 * Endpoints and parameters:
 * https://developers.google.com/identity/protocols/oauth2/web-server (code and refresh flow)
 * https://developers.google.com/identity/protocols/oauth2/native-app (PKCE S256)
 */
import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../errors.ts';
import { result, type CheckResult } from './types.ts';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const includesDocuments = (scopes: string[]) =>
  scopes.some((scope) =>
    /^https:\/\/www\.googleapis\.com\/auth\/(drive|documents)(\.|$)/.test(scope),
  );
export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';

/**
 * The one secret of a `google` connection: the client secret as typed in, and after the consent a
 * JSON object that also holds the refresh token.
 */
export interface GoogleSecret {
  client_secret: string;
  refresh_token?: string;
}

export function parseGoogleSecret(value: string): GoogleSecret {
  if (!value.startsWith('{')) return { client_secret: value };
  return JSON.parse(value) as GoogleSecret;
}

export const encodeGoogleSecret = (secret: GoogleSecret): string => JSON.stringify(secret);

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function authorizationUrl(options: {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  challenge: string;
}): string {
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    response_type: 'code',
    scope: options.scopes.join(' '),
    // `offline` plus `consent` so that Google hands out a refresh token every time.
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state: options.state,
    code_challenge: options.challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  scope?: string;
}

async function tokenRequest(
  body: Record<string, string>,
  fetcher: typeof fetch,
): Promise<TokenResponse> {
  let response: Response;
  try {
    response = await fetcher(TOKEN_URL, {
      redirect: 'error',
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new AppError(502, 'google.unreachable', 'Google ist nicht erreichbar.');
  }
  const data = (await response.json().catch(() => null)) as
    (TokenResponse & { error?: string }) | null;
  if (response.ok && data?.access_token) return data;
  // Only the error code of Google: the rest of the body is not needed and may echo input.
  const error = typeof data?.error === 'string' ? data.error : `HTTP ${response.status}`;
  if (error === 'invalid_grant') {
    throw new AppError(
      409,
      'google.invalid_grant',
      'Google hat die Anmeldung zurückgezogen oder sie ist abgelaufen. Bitte neu verbinden.',
    );
  }
  if (error === 'invalid_client') {
    throw new AppError(
      409,
      'google.invalid_client',
      'Google lehnt Client-ID oder Client-Schlüssel ab.',
    );
  }
  throw new AppError(502, 'google.failed', `Google meldet einen Fehler: ${error}`);
}

export const exchangeCode = (
  options: {
    clientId: string;
    clientSecret: string;
    code: string;
    verifier: string;
    redirectUri: string;
  },
  fetcher: typeof fetch,
) =>
  tokenRequest(
    {
      grant_type: 'authorization_code',
      client_id: options.clientId,
      client_secret: options.clientSecret,
      code: options.code,
      code_verifier: options.verifier,
      redirect_uri: options.redirectUri,
    },
    fetcher,
  );

export const refreshAccessToken = (
  options: { clientId: string; clientSecret: string; refreshToken: string },
  fetcher: typeof fetch,
) =>
  tokenRequest(
    {
      grant_type: 'refresh_token',
      client_id: options.clientId,
      client_secret: options.clientSecret,
      refresh_token: options.refreshToken,
    },
    fetcher,
  );

/** "Prüfen": a refresh shows whether the stored grant still works. */
export async function checkGoogle(
  secret: GoogleSecret,
  clientId: string,
  scopes: string[],
  fetcher: typeof fetch,
): Promise<CheckResult> {
  if (!secret.refresh_token) return result('forbidden', { scopes });
  try {
    await refreshAccessToken(
      { clientId, clientSecret: secret.client_secret, refreshToken: secret.refresh_token },
      fetcher,
    );
    return result('ok', { scopes });
  } catch (error) {
    const code = (error as AppError).code;
    return result(
      code === 'google.unreachable'
        ? 'unreachable'
        : code === 'google.invalid_grant' || code === 'google.invalid_client'
          ? 'invalid_token'
          : 'unexpected',
      { scopes },
    );
  }
}
