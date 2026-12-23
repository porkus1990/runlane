/**
 * Failed-login protection: counters per account and per client address, kept in the database so a
 * restart does not reset them. After a few failures every further attempt is delayed with an
 * exponentially growing, capped back-off; accounts are never locked for good (otherwise a third
 * party could lock people out). Unknown e-mail addresses are counted like known ones, so the
 * counters are no oracle. Keys are HMACs, the e-mail address and the IP are never stored.
 */
import { createHmac } from 'node:crypto';
import type { Repositories } from '@runlane/db';
import { AppError } from '../errors.ts';

type Kind = 'account' | 'ip';

/** Failures before the delay starts (an address is shared by many users, so it gets more). */
export const FREE_ATTEMPTS: Record<Kind, number> = { account: 5, ip: 15 };
/** Longest delay in seconds. */
export const MAX_DELAY_SECONDS = 15 * 60;
/** A counter starts over this long after its first failure of the window. */
export const WINDOW_MS = 60 * 60 * 1000;
const PURGE_EVERY_MS = 60 * 1000;

export interface LoginGuard {
  /** Throws 429 with `retry-after` while a delay applies to the account or the address. */
  assertAllowed(email: string, ip: string): void;
  recordFailure(email: string, ip: string): void;
  /** Resets only the account counter, never the address counter. */
  recordSuccess(email: string): void;
  /** Short non-reversible tag of an e-mail address for audit entries (12 hex characters). */
  emailTag(email: string): string;
}

export function createLoginGuard(
  repos: Repositories,
  secret: Buffer,
  now: () => number = Date.now,
): LoginGuard {
  // Derived key: the counters are not linkable to anything outside this instance.
  const key = createHmac('sha256', secret).update('runlane/login-attempts/v1').digest();
  const hash = (kind: Kind, value: string) =>
    createHmac('sha256', key).update(`${kind}:${value}`).digest('hex');
  const accountHash = (email: string) => hash('account', email.trim().toLowerCase());
  let lastPurge = 0;

  const purge = () => {
    const t = now();
    if (t - lastPurge < PURGE_EVERY_MS) return;
    lastPurge = t;
    repos.loginAttempts.purge(new Date(t - WINDOW_MS).toISOString(), new Date(t).toISOString());
  };

  const bump = (kind: Kind, keyHash: string) => {
    const t = now();
    const row = repos.loginAttempts.find(kind, keyHash);
    const fresh = !row || Date.parse(row.window_start) + WINDOW_MS <= t;
    const count = (fresh ? 0 : row.count) + 1;
    const over = count - FREE_ATTEMPTS[kind];
    const delay = over >= 0 ? Math.min(MAX_DELAY_SECONDS, 2 ** (over + 1)) : 0;
    repos.loginAttempts.save(kind, keyHash, {
      window_start: fresh ? new Date(t).toISOString() : row.window_start,
      count,
      locked_until: delay > 0 ? new Date(t + delay * 1000).toISOString() : null,
    });
  };

  return {
    assertAllowed(email, ip) {
      purge();
      const t = now();
      let wait = 0;
      for (const [kind, keyHash] of [
        ['account', accountHash(email)],
        ['ip', hash('ip', ip)],
      ] as const) {
        const until = repos.loginAttempts.find(kind, keyHash)?.locked_until;
        if (until) wait = Math.max(wait, Date.parse(until) - t);
      }
      if (wait > 0) {
        const retryAfter = Math.ceil(wait / 1000);
        throw new AppError(
          429,
          'auth.login_throttled',
          'Zu viele Fehlversuche. Bitte später erneut versuchen.',
          { retry_after: retryAfter },
          { 'retry-after': String(retryAfter) },
        );
      }
    },
    recordFailure(email, ip) {
      bump('account', accountHash(email));
      bump('ip', hash('ip', ip));
    },
    recordSuccess: (email) => repos.loginAttempts.clear('account', accountHash(email)),
    emailTag: (email) => accountHash(email).slice(0, 12),
  };
}
