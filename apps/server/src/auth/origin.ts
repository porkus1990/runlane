/**
 * Which browser origins may send state-changing requests and open the terminal WebSocket.
 *
 * Trusted: the origin of `publicUrl` and the entries of `RUNLANE_ALLOWED_ORIGINS`. The `Host` header
 * is never trusted on its own, because a client or a rebinding attacker chooses it. One exception
 * keeps local development working: if `publicUrl` itself is a loopback address (the default when it
 * is not configured), a request whose `Origin` and `Host` are the same loopback host is accepted.
 * A public deployment must set `RUNLANE_PUBLIC_URL`; with it the loopback rule does not apply.
 */
import type { Config } from '../config.ts';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK.has(hostname) || /^127\.\d+\.\d+\.\d+$/.test(hostname);
}

export function trustedOrigins(config: Config): Set<string> {
  return new Set([new URL(config.publicUrl).origin, ...config.allowedOrigins]);
}

/** True if the `Origin` header value is acceptable for this deployment. */
export function isTrustedOrigin(
  config: Config,
  origin: string | undefined,
  host: string | undefined,
): boolean {
  if (!origin || !URL.canParse(origin)) return false;
  const parsed = new URL(origin);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (trustedOrigins(config).has(parsed.origin)) return true;
  return (
    isLoopbackHost(new URL(config.publicUrl).hostname) &&
    isLoopbackHost(parsed.hostname) &&
    host !== undefined &&
    parsed.host === host
  );
}
