import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';

const WINDOW_MS = 60_000;
const MAX_ENTRIES = 10_000;

interface Window {
  start: number;
  count: number;
}

// The counters live in memory of this process: with several server processes each one counts
// on its own, and a restart resets them. That is acceptable for an abuse brake (E-04); the
// single-node profile (E-07) runs one process.
const windows = new WeakMap<AppContext, Map<string, Window>>();

/** Counts one request of a token; throws 429 with `retry-after` over `tokenRatePerMinute`. */
export function enforceTokenRate(ctx: AppContext, tokenId: string, now = Date.now()): void {
  const limit = ctx.config.tokenRatePerMinute;
  if (limit <= 0) return;
  let map = windows.get(ctx);
  if (!map) windows.set(ctx, (map = new Map()));
  if (map.size > MAX_ENTRIES) {
    for (const [id, window] of map) if (now - window.start >= WINDOW_MS) map.delete(id);
  }
  let window = map.get(tokenId);
  if (!window || now - window.start >= WINDOW_MS)
    map.set(tokenId, (window = { start: now, count: 0 }));
  if (++window.count > limit) {
    const retry = Math.max(1, Math.ceil((window.start + WINDOW_MS - now) / 1000));
    throw new AppError(429, 'common.rate_limited', 'Zu viele Anfragen.', undefined, {
      'retry-after': String(retry),
    });
  }
}
