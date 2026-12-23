import { hasWriteScope, type ApiScope } from '@runlane/shared';

const DAY_MS = 24 * 60 * 60_000;
/** Mirrors the server policy (DECISIONS E-04); the server enforces it, this only guides the form. */
export const DEFAULT_TOKEN_DAYS = 90;
export const GLOBAL_WRITE_MAX_DAYS = 30;
export const EXPIRY_WARNING_DAYS = 14;

export type TokenKind = 'runner' | 'read' | 'write';
const SCOPES: Record<TokenKind, ApiScope[]> = {
  runner: ['runner'],
  read: ['api:read'],
  write: ['api:read', 'api:write'],
};

export const isGlobalWrite = (kind: TokenKind, project: string) => !project && kind === 'write';

/** Request body of `POST /api-tokens`; a global write token needs the confirmation flag. */
export function tokenBody(
  form: { name: string; kind: TokenKind; project: string; days: number; confirmed: boolean },
  now = new Date(),
) {
  return {
    name: form.name,
    project_id: form.project || null,
    scopes: SCOPES[form.kind],
    expires_at: new Date(now.getTime() + form.days * DAY_MS).toISOString(),
    ...(isGlobalWrite(form.kind, form.project) ? { confirm_global_write: form.confirmed } : {}),
  };
}

export interface TokenBadges {
  unlimited: boolean;
  globalWrite: boolean;
  expired: boolean;
  /** Whole days left when the token expires within the warning window. */
  expiresInDays: number | null;
}

export function tokenBadges(
  token: { project_id: string | null; scopes: ApiScope[]; expires_at: string | null },
  now = new Date(),
): TokenBadges {
  const left = token.expires_at === null ? null : Date.parse(token.expires_at) - now.getTime();
  return {
    unlimited: left === null,
    globalWrite: token.project_id === null && hasWriteScope(token.scopes),
    expired: left !== null && left <= 0,
    expiresInDays:
      left !== null && left > 0 && left <= EXPIRY_WARNING_DAYS * DAY_MS
        ? Math.ceil(left / DAY_MS)
        : null,
  };
}
