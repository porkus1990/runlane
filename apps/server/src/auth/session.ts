import type { FastifyReply } from 'fastify';
import type { AppContext } from '../context.ts';
import { hashToken, randomToken } from './tokens.ts';

export const SESSION_COOKIE = 'werkbank_session';

export function startSession(ctx: AppContext, reply: FastifyReply, userId: string): void {
  const MAX_AGE_SECONDS = ctx.config.sessionHours * 3600;
  const token = randomToken();
  ctx.repos.sessions.deleteExpired(new Date().toISOString());
  ctx.repos.sessions.create({
    user_id: userId,
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + MAX_AGE_SECONDS * 1000).toISOString(),
  });
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: ctx.config.publicUrl.startsWith('https:'),
    maxAge: MAX_AGE_SECONDS,
  });
}
