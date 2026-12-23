/**
 * Wire protocol between the server and a plugin that offers sync connectors (SY-9). It runs over the MCP
 * connection the plugin host already has, as three internal tools. The plugin does not need network access of its
 * own: every HTTP request of the connector is handed to the server (`fetch` event), which runs it through its
 * pinned fetcher and hands the answer back with `runlane_sync_resume`.
 *
 *   server -> runlane_sync_start   -> plugin answers with `fetch`, `done` or `error`
 *   server -> runlane_sync_resume  -> same answers again, until `done` or `error`
 *   server -> runlane_sync_abort   -> the call stops (best effort; the server also ends the process)
 */
import { z } from 'zod';
import { SYNC_ERROR_KINDS } from '@runlane/sync-sdk';

export const SYNC_TOOL_PREFIX = 'runlane_sync_';
export const SYNC_START_TOOL = `${SYNC_TOOL_PREFIX}start`;
export const SYNC_RESUME_TOOL = `${SYNC_TOOL_PREFIX}resume`;
export const SYNC_ABORT_TOOL = `${SYNC_TOOL_PREFIX}abort`;

export const SYNC_METHODS = [
  'describe',
  'listBoards',
  'pull',
  'push',
  'addComment',
  'verifyWebhook',
] as const;
export type SyncMethod = (typeof SYNC_METHODS)[number];

/** Limits of the channel; the server enforces them, the plugin side stays below them. */
export const SYNC_BRIDGE_LIMITS = {
  /** Largest request body a connector may send through the server. */
  maxRequestBodyBytes: 1024 * 1024,
  /** Largest response body handed back to the connector. */
  maxResponseBodyBytes: 4 * 1024 * 1024,
  /** Requests one call may make. */
  maxFetchesPerCall: 200,
  /** Serialized size of a final result. */
  maxResultBytes: 8 * 1024 * 1024,
  maxHeaderCount: 64,
  maxUrlLength: 4096,
  /** Parallel calls one plugin process holds. */
  maxSessions: 8,
} as const;

export const syncStartArgsSchema = z.strictObject({
  connector: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
  /** Configuration of the source; validated by the connector. */
  config: z.unknown(),
  method: z.enum(SYNC_METHODS),
  input: z.unknown(),
  /** Opaque credentials of the chosen connection, valid for this one call only. */
  credentials: z.record(z.string(), z.unknown()),
  /** The plugin cancels the call itself after this time (the server has its own, stricter timer). */
  deadlineMs: z.number().int().min(1).max(600_000),
});
export type SyncStartArgs = z.infer<typeof syncStartArgsSchema>;

export const FETCH_FAILURES = ['aborted', 'failed', 'too_large', 'blocked'] as const;

export const syncResumeArgsSchema = z.strictObject({
  session: z.string().min(1).max(100),
  response: z
    .strictObject({
      status: z.number().int().min(200).max(599),
      headers: z.record(z.string(), z.string()),
      body: z.string(),
    })
    .optional(),
  failure: z.enum(FETCH_FAILURES).optional(),
});
export type SyncResumeArgs = z.infer<typeof syncResumeArgsSchema>;

export const syncAbortArgsSchema = z.strictObject({ session: z.string().min(1).max(100) });

export const fetchRequestSchema = z.strictObject({
  url: z.string().min(1).max(SYNC_BRIDGE_LIMITS.maxUrlLength),
  method: z.string().min(1).max(16),
  headers: z.record(z.string(), z.string()),
  body: z.string().nullable(),
});
export type BridgeFetchRequest = z.infer<typeof fetchRequestSchema>;

/** What the plugin answers to `start` and `resume`. */
export const syncEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('fetch'), session: z.string(), request: fetchRequestSchema }),
  z.strictObject({ kind: z.literal('done'), result: z.unknown() }),
  z.strictObject({
    kind: z.literal('error'),
    error: z.strictObject({
      kind: z.enum(SYNC_ERROR_KINDS),
      message: z.string().max(2000),
      retryAfterMs: z.number().int().min(0).optional(),
    }),
  }),
]);
export type SyncEvent = z.infer<typeof syncEventSchema>;
