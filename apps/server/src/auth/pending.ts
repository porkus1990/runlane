/**
 * Open OIDC and Google flows between "start" and "return", kept in the database so a restart
 * does not break them. One-time (the row is deleted when redeemed), valid five minutes, capped
 * per client address (a flood from one address only displaces that address's own entries).
 * Handles, sessions and addresses are stored as keyed hashes, the PKCE verifier encrypted.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { Repositories } from '@runlane/db';

export type PendingPurpose = 'oidc' | 'google';

export const PENDING_TTL_MS = 5 * 60_000;
export const PENDING_PER_IP = 20;
export const PENDING_TOTAL = 5000;

export interface PendingFlow {
  state: string;
  nonce: string | null;
  verifier: string;
  payload: Record<string, unknown>;
  /** True if the flow was bound to this session (or to none). */
  sessionMatches: (sessionId: string | undefined) => boolean;
}

export interface AuthPending {
  /** `handle` is what the browser brings back: the cookie value (OIDC) or the `state` (Google). */
  start(input: {
    purpose: PendingPurpose;
    handle: string;
    ip: string;
    state?: string;
    nonce?: string;
    verifier: string;
    sessionId?: string;
    payload?: Record<string, unknown>;
  }): void;
  /** Removes the flow atomically; `null` if unknown, used or expired. */
  redeem(purpose: PendingPurpose, handle: string): PendingFlow | null;
  purge(): void;
}

export function createAuthPending(
  repos: Repositories,
  secret: Buffer,
  now: () => number = () => Date.now(),
): AuthPending {
  const derive = (label: string) =>
    createHmac('sha256', secret).update(`runlane/auth-pending/${label}/v1`).digest();
  const macKey = derive('mac');
  const sealKey = derive('seal');
  const mac = (kind: string, value: string) =>
    createHmac('sha256', macKey).update(`${kind}:${value}`).digest('hex');

  const seal = (value: string, aad: string) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', sealKey, iv);
    cipher.setAAD(Buffer.from(aad));
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
  };
  const unseal = (sealed: string, aad: string): string | null => {
    try {
      const [iv, tag, body] = sealed.split('.').map((p) => Buffer.from(p, 'base64url'));
      const decipher = createDecipheriv('aes-256-gcm', sealKey, iv!, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(aad));
      decipher.setAuthTag(tag!);
      return Buffer.concat([decipher.update(body!), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  };

  return {
    start({ purpose, handle, ip, state, nonce, verifier, sessionId, payload }) {
      const t = now();
      const keyHash = mac(`handle:${purpose}`, handle);
      repos.authPending.insert(
        {
          purpose,
          key_hash: keyHash,
          ip_hash: mac('ip', ip),
          state: state ?? '',
          nonce: nonce ?? null,
          verifier_sealed: seal(verifier, `${purpose}:${keyHash}`),
          session_hash: sessionId ? mac('session', sessionId) : null,
          payload: JSON.stringify(payload ?? {}),
          expires_at: new Date(t + PENDING_TTL_MS).toISOString(),
        },
        new Date(t).toISOString(),
        { perIp: PENDING_PER_IP, total: PENDING_TOTAL },
      );
    },
    redeem(purpose, handle) {
      const keyHash = mac(`handle:${purpose}`, handle);
      const row = repos.authPending.consume(purpose, keyHash);
      if (!row || Date.parse(row.expires_at) <= now()) return null;
      const verifier = unseal(row.verifier_sealed, `${purpose}:${keyHash}`);
      if (verifier === null) return null;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(row.payload) as Record<string, unknown>;
      } catch {
        return null;
      }
      return {
        state: row.state,
        nonce: row.nonce,
        verifier,
        payload,
        sessionMatches: (sessionId) =>
          row.session_hash === null ||
          (sessionId !== undefined && mac('session', sessionId) === row.session_hash),
      };
    },
    purge: () => void repos.authPending.purge(new Date(now()).toISOString()),
  };
}
