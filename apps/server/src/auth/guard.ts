/**
 * Authentication for everything under `/api/`. Routes are closed by default; they opt out or
 * restrict access through their route config:
 *
 * - `public: true`: no login needed (login, webhooks with their own signature check)
 * - `ownerOnly: true`: owner session by default, see the explicit project review policy
 * - `sessionOnly: true`: only a logged-in browser, no API token
 * - `scopes: [...]`: API tokens need one of these (default: `api:read`/`api:write` by method)
 */
import type { FastifyRequest } from 'fastify';
import type { ApiScope, ApiToken, PublicUser, Session } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { restricted, authorizeProject } from './access.ts';
import { isTrustedOrigin } from './origin.ts';
import { idleDeadline, readSessionCookie, touchSession } from './session.ts';
import { auditTokenUse } from './token-audit.ts';
import { enforceTokenRate } from './token-rate.ts';
import { hashToken } from './tokens.ts';

export type Auth =
  { kind: 'session'; sessionId: string; user: PublicUser } | { kind: 'token'; token: ApiToken };

/** All a member with `must_change_password` may call until the password is changed. */
const PASSWORD_CHANGE_ONLY = new Set(['/api/auth/password', '/api/auth/logout', '/api/auth/me']);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function bearer(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
}

export function authenticate(ctx: AppContext, request: FastifyRequest): Auth | null {
  const now = new Date().toISOString();
  const token = bearer(request);
  if (token !== null) {
    const found = ctx.repos.apiTokens.findByHash(hashToken(token));
    if (!found || !unexpired(found.expires_at)) return null;
    ctx.repos.apiTokens.update(found.id, { last_used_at: now });
    return { kind: 'token', token: found };
  }
  const cookie = readSessionCookie(ctx, request.cookies);
  if (!cookie) return null;
  return sessionAuth(ctx, ctx.repos.sessions.findByTokenHash(hashToken(cookie)), true);
}

function unexpired(expiresAt: string | null): boolean {
  return expiresAt === null || Date.parse(expiresAt) > Date.now();
}

/** `touch` records the activity; without it an idle session is only refused. */
function sessionAuth(ctx: AppContext, session: Session | undefined, touch: boolean): Auth | null {
  if (!session || !unexpired(session.expires_at)) return null;
  const now = Date.now();
  if (touch) {
    if (touchSession(ctx, session, now)) return null;
  } else {
    const deadline = idleDeadline(ctx, session);
    if (deadline !== null && deadline <= now) return null;
  }
  const user = ctx.repos.users.get(session.user_id);
  if (!user || ctx.repos.access.identity(user.id)?.disabled) return null;
  const { password_hash: _hash, passkeys: _passkeys, ...publicUser } = user;
  return { kind: 'session', sessionId: session.id, user: publicUser };
}

/** Re-read credentials and account state without updating token usage. */
export function currentAuth(ctx: AppContext, auth: Auth): Auth | null {
  if (auth.kind === 'session')
    return sessionAuth(ctx, ctx.repos.sessions.get(auth.sessionId), false);
  const token = ctx.repos.apiTokens.get(auth.token.id);
  if (!token || token.hash !== auth.token.hash || !unexpired(token.expires_at)) return null;
  return { kind: 'token', token };
}

/**
 * Rejects state-changing browser requests from foreign pages (CSRF) and WebSocket upgrades.
 * The origin must match `publicUrl` or `RUNLANE_ALLOWED_ORIGINS` (see `origin.ts`). A request with
 * a session cookie and no `Origin` header is refused too; calls with an `Authorization` header
 * (API, runner and run tokens) do not depend on cookies and are exempt.
 */
function checkOrigin(ctx: AppContext, request: FastifyRequest): void {
  const { origin, upgrade, host } = request.headers;
  if (SAFE_METHODS.has(request.method) && !upgrade) return;
  if (bearer(request) !== null) return;
  if (origin === undefined && readSessionCookie(ctx, request.cookies) === undefined) return;
  if (!isTrustedOrigin(ctx.config, origin, host)) {
    throw new AppError(403, 'auth.bad_origin', 'Anfrage von fremder Herkunft abgelehnt.');
  }
}

export function guard(ctx: AppContext, request: FastifyRequest): void {
  // The registered route pattern, not the raw URL, so that encoding cannot bypass the check.
  if (!request.routeOptions.url?.startsWith('/api/')) return;
  checkOrigin(ctx, request);
  if (request.routeOptions.config.public) return;
  const auth = authorize(ctx, request, authenticate(ctx, request));
  // Counted and audited once per request, not again by `recheckAccess`.
  if (auth.kind === 'token') {
    enforceTokenRate(ctx, auth.token.id);
    auditTokenUse(ctx, auth.token, request.method, request.routeOptions.url ?? '');
  }
  request.auth = auth;
}

/** The account may have changed while the body was read or the route ran pre-validation. */
export function recheckAccess(ctx: AppContext, request: FastifyRequest): void {
  if (request.auth) request.auth = authorize(ctx, request, currentAuth(ctx, request.auth));
}

function authorize(ctx: AppContext, request: FastifyRequest, auth: Auth | null): Auth {
  if (!auth) throw new AppError(401, 'auth.required', 'Bitte anmelden.');
  const config = request.routeOptions.config;
  if (
    auth.kind === 'session' &&
    auth.user.must_change_password &&
    !PASSWORD_CHANGE_ONLY.has(request.routeOptions.url ?? '')
  ) {
    throw new AppError(
      403,
      'auth.password_change_required',
      'Das Passwort muss zuerst geändert werden.',
    );
  }
  if (restricted(auth)) authorizeProject(ctx, request, auth);
  else if (config.ownerOnly && (auth.kind !== 'session' || auth.user.role !== 'owner')) {
    throw new AppError(403, 'auth.forbidden', 'Keine Berechtigung.');
  }
  if (auth.kind === 'token') {
    const needed: ApiScope[] =
      config.scopes ??
      (SAFE_METHODS.has(request.method) ? ['api:read', 'api:write'] : ['api:write']);
    if (config.sessionOnly || !needed.some((scope) => auth.token.scopes.includes(scope))) {
      throw new AppError(403, 'auth.forbidden', 'Keine Berechtigung.');
    }
  }
  return auth;
}

/** Actor string of the request for `audit_log`, comments and card events. */
export function actorOf(request: FastifyRequest): string {
  if (request.auth?.kind === 'session') return `user:${request.auth.user.id}`;
  if (request.auth?.kind === 'token') return `token:${request.auth.token.id}`;
  return 'system';
}

/**
 * Commands that run on a runner, and how much needs an approval, are only for the logged-in owner:
 * an API token must not be able to run code or to switch the approvals off (D-212, D-330).
 */
export function assertOwnerChange(request: FastifyRequest, before: unknown, after: unknown): void {
  if (request.auth?.kind === 'session' && request.auth.user.role === 'owner') return;
  if (JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) return;
  throw new AppError(
    403,
    'auth.owner_only',
    'Befehle und Freigabestufen kann nur der angemeldete Besitzer ändern.',
  );
}
