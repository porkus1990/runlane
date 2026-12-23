/**
 * API token policy (DECISIONS E-04): every new token expires, tokens without a project binding
 * are read-only unless the owner confirms and the lifetime is short. Tokens created before this
 * policy keep working; `tokenFlags` marks them so the settings and the diagnostics can show them.
 */
import { hasWriteScope, type ApiScope } from '@runlane/shared';
import { AppError } from '../errors.ts';

const DAY_MS = 24 * 60 * 60_000;
export const DEFAULT_TOKEN_DAYS = 90;
export const GLOBAL_WRITE_MAX_DAYS = 30;
export const EXPIRY_WARNING_DAYS = 14;

export interface TokenRequest {
  project_id: string | null;
  scopes: readonly ApiScope[];
  expires_at: string | null;
  confirm_global_write: boolean;
}

export interface TokenPolicyConfig {
  tokenMaxDays: number;
}

/** The expiry a new token gets, or an `AppError` (400) when the request breaks the policy. */
export function resolveExpiry(
  config: TokenPolicyConfig,
  input: TokenRequest,
  isOwnerSession: boolean,
  now = new Date(),
): string {
  const globalWrite = input.project_id === null && hasWriteScope(input.scopes);
  if (globalWrite && !(input.confirm_global_write && isOwnerSession)) {
    throw new AppError(
      400,
      'runners.token_global_write',
      'Schreibrechte ohne Projektbindung brauchen die ausdrückliche Bestätigung des Besitzers.',
    );
  }
  const maxDays = globalWrite
    ? Math.min(config.tokenMaxDays, GLOBAL_WRITE_MAX_DAYS)
    : config.tokenMaxDays;
  const defaultDays = Math.min(DEFAULT_TOKEN_DAYS, maxDays);
  if (input.expires_at === null)
    return new Date(now.getTime() + defaultDays * DAY_MS).toISOString();
  const expires = Date.parse(input.expires_at);
  if (expires <= now.getTime()) {
    throw new AppError(
      400,
      'runners.token_expiry_past',
      'Das Ablaufdatum liegt in der Vergangenheit.',
    );
  }
  if (expires > now.getTime() + maxDays * DAY_MS) {
    throw new AppError(
      400,
      globalWrite ? 'runners.token_global_write_expiry' : 'runners.token_expiry_too_long',
      `Das Ablaufdatum darf höchstens ${maxDays} Tage in der Zukunft liegen.`,
      { max_days: maxDays },
    );
  }
  return new Date(expires).toISOString();
}

export interface TokenFlags {
  /** No expiry (created before the policy). */
  unlimited: boolean;
  /** Write scope without a project binding. */
  globalWrite: boolean;
  /** Runner token without a project binding (not usable for one-time workers, HW-1). */
  globalRunner: boolean;
  /** Expires within `EXPIRY_WARNING_DAYS` (not yet expired). */
  expiringSoon: boolean;
}

export function tokenFlags(
  token: { project_id: string | null; scopes: readonly ApiScope[]; expires_at: string | null },
  now = new Date(),
): TokenFlags {
  const expires = token.expires_at === null ? null : Date.parse(token.expires_at);
  return {
    unlimited: expires === null,
    globalWrite: token.project_id === null && hasWriteScope(token.scopes),
    globalRunner: token.project_id === null && token.scopes.includes('runner'),
    expiringSoon:
      expires !== null &&
      expires > now.getTime() &&
      expires - now.getTime() <= EXPIRY_WARNING_DAYS * DAY_MS,
  };
}
