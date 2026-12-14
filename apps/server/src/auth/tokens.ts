import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const randomToken = (prefix = ''): string => prefix + randomBytes(32).toString('base64url');

/** Tokens have 256 bits of entropy, so a plain SHA-256 is enough to store them. */
export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export const safeEqual = (a: string, b: string): boolean =>
  timingSafeEqual(Buffer.from(hashToken(a)), Buffer.from(hashToken(b)));
