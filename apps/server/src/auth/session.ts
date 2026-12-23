import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.ts';
import { deviceLabel, ipPrefix } from './device.ts';
import { hashToken, randomToken } from './tokens.ts';

/** Cookie name without TLS (also read when `__Host-` is in use, for sessions from before the switch). */
export const SESSION_COOKIE = 'runlane_session';
/** Name of the Werkbank era: still read and deleted, never written (HR-2). */
export const LEGACY_SESSION_COOKIE = 'werkbank_session';
/** `__Host-` needs Secure, Path=/ and no Domain, so it is only used when `publicUrl` is https. */
export const HOST_SESSION_COOKIE = '__Host-runlane_session';

const isHttps = (ctx: AppContext) => ctx.config.publicUrl.startsWith('https:');

export function sessionCookieName(ctx: AppContext): string {
  return isHttps(ctx) ? HOST_SESSION_COOKIE : SESSION_COOKIE;
}

/** The session token sent by the browser: the current name first, then the older ones. */
export function readSessionCookie(
  ctx: AppContext,
  cookies: Record<string, string | undefined>,
): string | undefined {
  return (
    cookies[sessionCookieName(ctx)] ||
    cookies[SESSION_COOKIE] ||
    cookies[LEGACY_SESSION_COOKIE] ||
    undefined
  );
}

/** Deletes all cookie names (logout). */
export function clearSessionCookies(ctx: AppContext, reply: FastifyReply): void {
  const secure = isHttps(ctx) ? { secure: true } : {};
  reply.clearCookie(LEGACY_SESSION_COOKIE, { path: '/', ...secure });
  reply.clearCookie(SESSION_COOKIE, { path: '/', ...secure });
  if (isHttps(ctx)) reply.clearCookie(HOST_SESSION_COOKIE, { path: '/', secure: true });
}

/**
 * Starts a session and ends the one the browser sent along (no session survives a new sign-in).
 * `authenticationExpiresAt` caps the lifetime by the age of an OIDC sign-in.
 */
export function startSession(
  ctx: AppContext,
  request: FastifyRequest,
  reply: FastifyReply,
  userId: string,
  authenticationExpiresAt = Infinity,
): void {
  const { sessions } = ctx.repos;
  const now = Date.now();
  const expiresAt = Math.min(now + ctx.config.sessionHours * 3_600_000, authenticationExpiresAt);
  const token = randomToken();
  const previousToken = readSessionCookie(ctx, request.cookies);
  const previousId = ctx.db.$client.transaction(() => {
    const previous = previousToken && sessions.findByTokenHash(hashToken(previousToken));
    if (previous) sessions.delete(previous.id);
    sessions.deleteExpired(new Date(now).toISOString());
    sessions.create({
      user_id: userId,
      token_hash: hashToken(token),
      expires_at: new Date(expiresAt).toISOString(),
      last_used_at: new Date(now).toISOString(),
      device: deviceLabel(request.headers['user-agent']),
      ip_prefix: ipPrefix(request.ip),
    });
    return previous ? previous.id : undefined;
  })();
  if (previousId) ctx.live.revoke('session', previousId);
  reply.setCookie(sessionCookieName(ctx), token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps(ctx),
    maxAge: Math.ceil((expiresAt - now) / 1000),
  });
  // Older cookie names are deleted when the browser switches to `__Host-`; without TLS the new
  // name simply takes precedence when reading.
  if (isHttps(ctx)) {
    reply.clearCookie(LEGACY_SESSION_COOKIE, { path: '/', secure: true });
    reply.clearCookie(SESSION_COOKIE, { path: '/', secure: true });
  }
}

/** Ends all sessions of an account (optionally keeping one) and closes their live connections. */
export function revokeSessions(ctx: AppContext, userId: string, exceptId?: string): void {
  for (const session of ctx.repos.sessions.forUser(userId)) {
    if (session.id === exceptId) continue;
    ctx.repos.sessions.delete(session.id);
    ctx.live.revoke('session', session.id);
  }
}

/** Writes to the session table at most once per minute and session (activity refresh). */
export const ACTIVITY_WRITE_MS = 60_000;

type SessionRow = { id: string; created_at: string; last_used_at: string | null };

/** Last activity of a session, falling back to its creation for rows from before the column. */
export function lastActivity(session: SessionRow): number {
  return Date.parse(session.last_used_at ?? session.created_at);
}

/** Moment the idle timeout ends the session; null when it is switched off. */
export function idleDeadline(ctx: AppContext, session: SessionRow): number | null {
  const minutes = ctx.config.sessionIdleMinutes;
  return minutes > 0 ? lastActivity(session) + minutes * 60_000 : null;
}

/** Ends an idle session; true when it was idle. Otherwise records the activity (throttled). */
export function touchSession(ctx: AppContext, session: SessionRow, now: number): boolean {
  const deadline = idleDeadline(ctx, session);
  if (deadline !== null && deadline <= now) {
    ctx.repos.sessions.delete(session.id);
    ctx.live.revoke('session', session.id);
    return true;
  }
  if (now - lastActivity(session) >= ACTIVITY_WRITE_MS) {
    ctx.repos.sessions.update(session.id, { last_used_at: new Date(now).toISOString() });
  }
  return false;
}
