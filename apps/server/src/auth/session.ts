import type { FastifyReply } from 'fastify';
import type { AppContext } from '../context.ts';
import { hashToken, randomToken } from './tokens.ts';

export const SESSION_COOKIE = 'werkbank_session';

export function startSession(
  ctx: AppContext,
  reply: FastifyReply,
  userId: string,
  previousToken?: string,
  authenticationExpiresAt = Infinity,
): void {
  const { sessions } = ctx.repos;
  const now = Date.now();
  const expiresAt = Math.min(now + ctx.config.sessionHours * 3_600_000, authenticationExpiresAt);
  const token = randomToken();
  const previousId = ctx.db.$client.transaction(() => {
    const previous = previousToken && sessions.findByTokenHash(hashToken(previousToken));
    if (previous) sessions.delete(previous.id);
    sessions.deleteExpired(new Date(now).toISOString());
    sessions.create({
      user_id: userId,
      token_hash: hashToken(token),
      expires_at: new Date(expiresAt).toISOString(),
    });
    return previous ? previous.id : undefined;
  })();
  if (previousId) ctx.live.revoke('session', previousId);
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: ctx.config.publicUrl.startsWith('https:'),
    maxAge: Math.ceil((expiresAt - now) / 1000),
  });
}
