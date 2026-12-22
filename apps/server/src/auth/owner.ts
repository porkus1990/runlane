/** Owner account on first start: from the environment, otherwise through a one-time setup link. */
import type { FastifyBaseLogger } from 'fastify';
import type { AppContext } from '../context.ts';
import { hashPassword } from './password.ts';
import { randomToken } from './tokens.ts';

export async function ensureOwner(ctx: AppContext, log: FastifyBaseLogger): Promise<void> {
  if (ctx.repos.users.count() > 0) return;
  const { owner, publicUrl, setupToken } = ctx.config;
  if (owner) {
    ctx.repos.users.create({
      email: owner.email.toLowerCase(),
      name: 'Besitzer',
      password_hash: await hashPassword(owner.password),
      role: 'owner',
    });
    log.info('Besitzerkonto aus WERKBANK_OWNER_EMAIL angelegt.');
    return;
  }
  ctx.setupToken = setupToken ?? randomToken();
  // In the URL fragment, so the token never reaches a request log.
  if (process.send && process.env.WERKBANK_SOLO_LAUNCHER === '1') return;
  log.warn(`Ersteinrichtung: ${publicUrl}/setup#token=${ctx.setupToken}`);
}
