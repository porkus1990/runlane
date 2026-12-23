/**
 * Retry helper shared by all HTTP providers.
 *
 * - Only idempotent requests (GET, HEAD) are repeated; a write is never sent twice automatically.
 * - 5xx answers and network errors: up to `retries` repetitions, exponential backoff with jitter.
 * - Rate limits (429, or 403 with an exhausted limit): `Retry-After` / `x-ratelimit-reset` are
 *   honoured, but only up to `maxWaitMs`. A longer wait is never slept here: the response is
 *   handed back so that the caller can report `retry_after_ms` and continue later.
 *
 * Sources (read 17.12.2026):
 * https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
 * https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
 */

export interface RetryOptions {
  /** Repetitions after the first attempt. Default 3. */
  retries?: number;
  /** Longest wait that is slept for a rate limit. Default 60 s. */
  maxWaitMs?: number;
  /** First backoff step for 5xx and network errors. Default 500 ms. */
  baseMs?: number;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable for tests, returns [0, 1). */
  random?: () => number;
  /** Injectable for tests. */
  now?: () => number;
}

export const DEFAULT_MAX_WAIT_MS = 60_000;
/** Wait assumed for a rate limit that does not say when it ends (GitHub: "at least a minute"). */
export const UNKNOWN_LIMIT_WAIT_MS = 60_000;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Wait in ms announced by `Retry-After` (seconds or HTTP date), or `null`. */
function retryAfter(response: Response, now: number): number | null {
  const value = response.headers.get('retry-after');
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

/**
 * How long a rate-limited response asks to wait, or `null` if the response is not a rate limit.
 * 403 only counts if the limit is used up or `Retry-After` is present (plain 403 is "forbidden").
 */
export function rateLimitWaitMs(response: Response, now = Date.now()): number | null {
  const { status, headers } = response;
  const limited =
    status === 429 ||
    (status === 403 &&
      (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')));
  if (!limited) return null;
  const announced = retryAfter(response, now);
  if (announced !== null) return announced;
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - now);
  return UNKNOWN_LIMIT_WAIT_MS;
}

/** Exponential backoff with jitter: `baseMs * 2^n`, scaled by a factor in [0.5, 1). Shared with the sync engine. */
export function backoffMs(n: number, baseMs: number, random: () => number = Math.random): number {
  return baseMs * 2 ** n * (0.5 + 0.5 * random());
}

const isIdempotent = (method: string) => ['GET', 'HEAD'].includes(method.toUpperCase());

/**
 * Runs `attempt` until it returns a final response. Returns the last response (also a failed
 * one) so that the caller decides how to report it; throws the last network error.
 */
export async function fetchWithRetry(
  method: string,
  attempt: () => Promise<Response>,
  options: RetryOptions = {},
): Promise<Response> {
  const {
    retries = 3,
    maxWaitMs = DEFAULT_MAX_WAIT_MS,
    baseMs = 500,
    sleep = defaultSleep,
    random = Math.random,
    now = Date.now,
  } = options;
  const repeat = isIdempotent(method);
  const backoff = (n: number) => backoffMs(n, baseMs, random);

  for (let n = 0; ; n++) {
    let response: Response;
    try {
      response = await attempt();
    } catch (error) {
      if (!repeat || n >= retries) throw error;
      await sleep(backoff(n));
      continue;
    }
    if (!repeat || n >= retries) return response;
    if (response.status >= 500) {
      await response.body?.cancel().catch(() => {});
      const announced = retryAfter(response, now());
      await sleep(announced !== null ? Math.min(announced, maxWaitMs) : backoff(n));
      continue;
    }
    const wait = rateLimitWaitMs(response, now());
    if (wait !== null && wait <= maxWaitMs) {
      await response.body?.cancel().catch(() => {});
      await sleep(wait);
      continue;
    }
    return response;
  }
}
