import type { ApiToken } from '@runlane/shared';
import type { AppContext } from '../context.ts';

const INTERVAL_MS = 3_600_000;
const MAX_ENTRIES = 10_000;

// The time of the last entry per token lives in memory of this process: with several server
// processes each one logs on its own, and after a restart the next use is logged again. That is
// intended (at most one entry per hour and token per process) and keeps the hot path free of
// writes except once per hour.
const logged = new WeakMap<AppContext, Map<string, number>>();

/**
 * Writes `token.used` for the first use of a token in each hour. Only ids, binding, method and
 * route pattern (no query, no token value) are stored.
 */
export function auditTokenUse(
  ctx: AppContext,
  token: ApiToken,
  method: string,
  route: string,
  now = Date.now(),
): void {
  let map = logged.get(ctx);
  if (!map) logged.set(ctx, (map = new Map()));
  const last = map.get(token.id);
  if (last !== undefined && now - last < INTERVAL_MS) return;
  if (map.size > MAX_ENTRIES) {
    for (const [id, at] of map) if (now - at >= INTERVAL_MS) map.delete(id);
  }
  map.set(token.id, now);
  ctx.repos.auditLog.create({
    actor: `token:${token.id}`,
    action: 'token.used',
    target: token.id,
    details: { project_id: token.project_id, method, route },
  });
}
