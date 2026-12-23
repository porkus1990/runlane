import { z } from 'zod';

/** Fixed error classes; the engine decides retry and status from these, never from message text. */
export const SYNC_ERROR_KINDS = [
  'rate_limited',
  'unauthorized',
  'not_found',
  'invalid_config',
  'transient',
  'permanent',
] as const;
export const syncErrorKindSchema = z.enum(SYNC_ERROR_KINDS);
export type SyncErrorKind = z.infer<typeof syncErrorKindSchema>;

/** Kinds the engine may retry with backoff. */
export const RETRYABLE_ERROR_KINDS: readonly SyncErrorKind[] = ['rate_limited', 'transient'];

export interface SyncErrorOptions {
  /** Required for `rate_limited` (0 if the system gave no hint). */
  retryAfterMs?: number;
  cause?: unknown;
}

/**
 * The only error type connectors throw. The message must be free of secrets and of foreign text beyond what is
 * needed to diagnose; use `scrubSecrets` on anything taken from the external system.
 */
export class SyncError extends Error {
  readonly kind: SyncErrorKind;
  readonly retryAfterMs: number | undefined;

  constructor(kind: SyncErrorKind, message: string, options: SyncErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'SyncError';
    this.kind = kind;
    this.retryAfterMs =
      kind === 'rate_limited' ? Math.max(0, options.retryAfterMs ?? 0) : undefined;
  }

  get retryable(): boolean {
    return RETRYABLE_ERROR_KINDS.includes(this.kind);
  }
}

export function isSyncError(value: unknown): value is SyncError {
  return value instanceof SyncError;
}

/** Longest message a connector error may carry. */
export const MAX_ERROR_MESSAGE_LENGTH = 500;

/**
 * Replaces every credential value found in `text` with `[redacted]` and cuts the result to a fixed length.
 * Credentials are the string values (nested) of the opaque credentials object; very short values are ignored.
 */
export function scrubSecrets(text: string, credentials: unknown): string {
  let out = text;
  for (const secret of collectStrings(credentials)) {
    if (secret.length >= 4) out = out.split(secret).join('[redacted]');
  }
  return out.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${out.slice(0, MAX_ERROR_MESSAGE_LENGTH)}...`
    : out;
}

function collectStrings(value: unknown, depth = 0): string[] {
  if (typeof value === 'string') return [value];
  if (depth > 5 || value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap((v) => collectStrings(v, depth + 1));
}

/**
 * Maps an HTTP status to an error class. 401/403 -> unauthorized, 404/410 -> not_found, 429 -> rate_limited,
 * 408/5xx -> transient, other 4xx -> permanent.
 */
export function classifyHttpStatus(status: number): SyncErrorKind {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404 || status === 410) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status === 408 || status >= 500) return 'transient';
  return 'permanent';
}

/** Parses a `Retry-After` header given in seconds into milliseconds (capped at one hour, 0 if unusable). */
export function parseRetryAfterMs(header: string | null | undefined): number {
  if (!header) return 0;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return 0;
  return Math.min(seconds * 1000, 3_600_000);
}
