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
import type { ApiScope, ApiToken, PublicUser } from '@werkbank/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { restricted, authorizeProject } from './access.ts';
import { SESSION_COOKIE } from './session.ts';
import { hashToken } from './tokens.ts';

export type Auth =
  { kind: 'session'; sessionId: string; user: PublicUser } | { kind: 'token'; token: ApiToken };

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function bearer(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  return header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
}

function authenticate(ctx: AppContext, request: FastifyRequest): Auth | null {
  const now = new Date().toISOString();
  const token = bearer(request);
  if (token !== null) {
    const found = ctx.repos.apiTokens.findByHash(hashToken(token));
    if (!found || (found.expires_at !== null && found.expires_at <= now)) return null;
    ctx.repos.apiTokens.update(found.id, { last_used_at: now });
    return { kind: 'token', token: found };
  }
  const cookie = request.cookies[SESSION_COOKIE];
  if (!cookie) return null;
  const session = ctx.repos.sessions.findByTokenHash(hashToken(cookie));
  if (!session || session.expires_at <= now) return null;
  const user = ctx.repos.users.get(session.user_id);
  if (!user || ctx.repos.access.identity(user.id)?.disabled) return null;
  const { password_hash: _hash, passkeys: _passkeys, ...publicUser } = user;
  return { kind: 'session', sessionId: session.id, user: publicUser };
}

/** Rejects state-changing browser requests from foreign pages (CSRF). */
function checkOrigin(ctx: AppContext, request: FastifyRequest): void {
  const { origin, upgrade, host } = request.headers;
  if (SAFE_METHODS.has(request.method) && !upgrade) return;
  if (!origin || bearer(request) !== null) return;
  const sameHost = URL.canParse(origin) && new URL(origin).host === host;
  if (!sameHost && origin !== new URL(ctx.config.publicUrl).origin) {
    throw new AppError(403, 'auth.bad_origin', 'Anfrage von fremder Herkunft abgelehnt.');
  }
}

export function guard(ctx: AppContext, request: FastifyRequest): void {
  // The registered route pattern, not the raw URL, so that encoding cannot bypass the check.
  if (!request.routeOptions.url?.startsWith('/api/')) return;
  checkOrigin(ctx, request);
  const config = request.routeOptions.config;
  if (config.public) return;

  const auth = authenticate(ctx, request);
  if (!auth) throw new AppError(401, 'auth.required', 'Bitte anmelden.');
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
  request.auth = auth;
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
