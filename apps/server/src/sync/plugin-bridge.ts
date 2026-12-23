/**
 * Server side of the sync bridge (SY-9): calls a connector that runs in a plugin process. The server starts the
 * plugin like any other plugin server (clean environment, private HOME, E-06), sends one call over MCP and answers
 * the HTTP requests of the connector with its own pinned fetcher. The plugin gets the credentials of the chosen
 * connection for this one call, and no network access is needed on its side.
 *
 * Everything the plugin returns is untrusted: it is size-checked and validated against the schemas of
 * `@runlane/sync-sdk`; what does not fit is dropped with a fixed error code (`PluginBridgeError.code`).
 */
import type { Client } from '@modelcontextprotocol/client';
import type { Upstream } from '@runlane/mcp-gateway';
import { connectUpstream } from '@runlane/mcp-gateway/upstream';
import {
  SYNC_ABORT_TOOL,
  SYNC_BRIDGE_LIMITS,
  SYNC_RESUME_TOOL,
  SYNC_START_TOOL,
  syncEventSchema,
  type BridgeFetchRequest,
  type SyncEvent,
  type SyncMethod,
} from '@runlane/plugin-sdk';
import {
  SyncError,
  addCommentInputSchema,
  addCommentResultSchema,
  boardPageSchema,
  connectorDescriptionSchema,
  listBoardsInputSchema,
  pullInputSchema,
  pullPageSchema,
  pushInputSchema,
  pushResultSchema,
  scrubSecrets,
  webhookRequestSchema,
  webhookVerdictSchema,
  type SyncErrorKind,
} from '@runlane/sync-sdk';
import { z } from 'zod';

/** Fixed codes for everything that goes wrong between server and plugin (never derived from plugin text). */
export const PLUGIN_BRIDGE_CODES = [
  'plugin_unavailable',
  'plugin_timeout',
  'plugin_response_invalid',
  'plugin_response_too_large',
  'plugin_protocol_error',
  'plugin_fetch_limit',
] as const;
export type PluginBridgeCode = (typeof PLUGIN_BRIDGE_CODES)[number];

const CODE_KIND: Record<PluginBridgeCode, SyncErrorKind> = {
  plugin_unavailable: 'transient',
  plugin_timeout: 'transient',
  plugin_response_invalid: 'permanent',
  plugin_response_too_large: 'permanent',
  plugin_protocol_error: 'permanent',
  plugin_fetch_limit: 'permanent',
};

/** A `SyncError` with a fixed `code`; the message is only the code. */
export class PluginBridgeError extends SyncError {
  readonly code: PluginBridgeCode;

  constructor(code: PluginBridgeCode, options: { cause?: unknown } = {}) {
    super(CODE_KIND[code], code, options);
    this.code = code;
  }
}

export const DEFAULT_CALL_TIMEOUT_MS = 60_000;
/** The plugin cancels itself a little after the server's timer, so the server's verdict is the visible one. */
const PLUGIN_GRACE_MS = 2000;

/** Does a `network:<host>` permission of the manifest allow `hostname`? `*` allows all, `*.x` allows subdomains. */
export function hostAllowed(hostname: string, permissions: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return permissions.some((permission) => {
    if (!permission.startsWith('network:')) return false;
    const pattern = permission.slice('network:'.length).toLowerCase();
    if (pattern === '*') return true;
    if (pattern.startsWith('*.'))
      return host.endsWith(pattern.slice(1)) && host.length > pattern.length - 1;
    return host === pattern;
  });
}

const OUTPUT: Record<SyncMethod, z.ZodType> = {
  describe: connectorDescriptionSchema,
  listBoards: boardPageSchema,
  pull: pullPageSchema,
  push: pushResultSchema,
  addComment: addCommentResultSchema,
  verifyWebhook: webhookVerdictSchema,
};
const INPUT: Record<SyncMethod, z.ZodType> = {
  describe: z.null(),
  listBoards: listBoardsInputSchema,
  pull: pullInputSchema,
  push: pushInputSchema,
  addComment: addCommentInputSchema,
  verifyWebhook: webhookRequestSchema,
};

const FORBIDDEN_REQUEST_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
]);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export interface BridgeDeps {
  /** Starts the plugin server; default is the gateway's `connectUpstream` (clean environment). */
  connect?: (plugin: Upstream, onStderr: (text: string) => void) => Promise<Client>;
  /** Log sink for the plugin's stderr (already free of credentials by contract; the caller may redact). */
  onStderr?: (text: string) => void;
  /** Override of `SYNC_BRIDGE_LIMITS` (tests only). */
  limits?: Partial<typeof SYNC_BRIDGE_LIMITS>;
}

export interface PluginCall {
  upstream: Upstream;
  /** `network:` permissions the owner confirmed; requests to other hosts are refused. */
  permissions: readonly string[];
  connector: string;
  config: unknown;
  method: SyncMethod;
  input: unknown;
  /** The server's fetcher; the only way the connector reaches the network. */
  fetch: typeof fetch;
  /** Opaque credentials of the chosen connection, handed over for this call only. */
  credentials: Readonly<Record<string, unknown>>;
  signal: AbortSignal;
  timeoutMs?: number;
}

type Answer =
  | { response: { status: number; headers: Record<string, string>; body: string } }
  | { failure: 'aborted' | 'failed' | 'too_large' | 'blocked' };

export function createPluginBridge(deps: BridgeDeps = {}) {
  const connect = deps.connect ?? connectUpstream;
  const limits = { ...SYNC_BRIDGE_LIMITS, ...deps.limits };

  async function readBody(response: Response): Promise<string | null> {
    const reader = response.body?.getReader();
    if (!reader) return '';
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limits.maxResponseBodyBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function serve(
    request: BridgeFetchRequest,
    call: PluginCall,
    signal: AbortSignal,
  ): Promise<Answer> {
    const method = request.method.toUpperCase();
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return { failure: 'blocked' };
    }
    const headerNames = Object.keys(request.headers);
    if (
      !METHODS.has(method) ||
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username !== '' ||
      url.password !== '' ||
      !hostAllowed(url.hostname, call.permissions) ||
      headerNames.length > limits.maxHeaderCount
    ) {
      return { failure: 'blocked' };
    }
    if (request.body !== null && Buffer.byteLength(request.body) > limits.maxRequestBodyBytes) {
      return { failure: 'too_large' };
    }
    const headers = Object.fromEntries(
      Object.entries(request.headers).filter(
        ([name]) => !FORBIDDEN_REQUEST_HEADERS.has(name.toLowerCase()),
      ),
    );
    try {
      // Redirects are handed back to the connector, so the host check applies to every hop.
      const response = await call.fetch(url, {
        method,
        headers,
        redirect: 'manual',
        signal,
        ...(request.body !== null && method !== 'GET' ? { body: request.body } : {}),
      });
      const body = await readBody(response);
      if (body === null) return { failure: 'too_large' };
      const out: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        if (name.toLowerCase() !== 'set-cookie') out[name] = value;
      });
      return { response: { status: response.status, headers: out, body } };
    } catch {
      return { failure: signal.aborted ? 'aborted' : 'failed' };
    }
  }

  function parseEvent(result: unknown): SyncEvent {
    const content =
      (result as { content?: { type: string; text?: string }[]; isError?: boolean } | null) ?? {};
    const first = content.content?.[0];
    if (content.isError || first?.type !== 'text' || typeof first.text !== 'string') {
      throw new PluginBridgeError('plugin_protocol_error');
    }
    if (Buffer.byteLength(first.text) > limits.maxResultBytes)
      throw new PluginBridgeError('plugin_response_too_large');
    let json: unknown;
    try {
      json = JSON.parse(first.text);
    } catch {
      throw new PluginBridgeError('plugin_response_invalid');
    }
    const parsed = syncEventSchema.safeParse(json);
    if (!parsed.success) throw new PluginBridgeError('plugin_response_invalid');
    return parsed.data;
  }

  /** Runs one connector call and returns the validated result. */
  return async function call(call: PluginCall): Promise<unknown> {
    if (call.signal.aborted) throw new SyncError('transient', 'Request aborted.');
    const input = INPUT[call.method].safeParse(call.input);
    if (!input.success) throw new SyncError('permanent', 'The input of the call is invalid.');

    const timeoutMs = call.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    const timer = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      timer.abort();
    }, timeoutMs);
    const signal = AbortSignal.any([call.signal, timer.signal]);
    const stopped = new Promise<never>((_, reject) => {
      const stop = () =>
        reject(
          timedOut
            ? new PluginBridgeError('plugin_timeout')
            : new SyncError('transient', 'Request aborted.'),
        );
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    });
    stopped.catch(() => {});
    // Whatever the plugin does or does not do, the call ends with the abort.
    const guard = <T>(promise: Promise<T>) => Promise.race([promise, stopped]);

    let client: Client | null = null;
    let session: string | null = null;
    try {
      try {
        client = await guard(connect(call.upstream, (text: string) => deps.onStderr?.(text)));
      } catch (error) {
        if (error instanceof SyncError) throw error;
        throw new PluginBridgeError('plugin_unavailable', { cause: error });
      }
      const open: Client = client;
      const tool = async (name: string, args: Record<string, unknown>): Promise<SyncEvent> => {
        try {
          return parseEvent(
            await guard(open.callTool({ name, arguments: args }, { signal, timeout: timeoutMs })),
          );
        } catch (error) {
          if (error instanceof SyncError) throw error;
          if (signal.aborted)
            throw timedOut
              ? new PluginBridgeError('plugin_timeout')
              : new SyncError('transient', 'Request aborted.');
          throw new PluginBridgeError('plugin_unavailable', { cause: error });
        }
      };

      let event = await tool(SYNC_START_TOOL, {
        connector: call.connector,
        config: call.config ?? {},
        method: call.method,
        input: input.data ?? null,
        credentials: { ...call.credentials },
        deadlineMs: Math.min(timeoutMs + PLUGIN_GRACE_MS, 600_000),
      });
      let fetches = 0;
      while (event.kind === 'fetch') {
        session = event.session;
        fetches += 1;
        if (fetches > limits.maxFetchesPerCall) throw new PluginBridgeError('plugin_fetch_limit');
        const answer = await guard(serve(event.request, call, signal));
        event = await tool(SYNC_RESUME_TOOL, { session: event.session, ...answer });
      }
      session = null;
      if (event.kind === 'error') {
        const { kind, message, retryAfterMs } = event.error;
        throw new SyncError(kind, scrubSecrets(message, call.credentials), {
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        });
      }
      const output = OUTPUT[call.method].safeParse(event.result);
      if (!output.success) throw new PluginBridgeError('plugin_response_invalid');
      if (call.method === 'push') {
        const sent = (input.data as { changes: { idempotencyKey: string }[] }).changes;
        const got = output.data as { idempotencyKey: string }[];
        if (
          got.length !== sent.length ||
          got.some((r, i) => r.idempotencyKey !== sent[i]!.idempotencyKey)
        ) {
          throw new PluginBridgeError('plugin_response_invalid');
        }
      }
      return output.data;
    } finally {
      clearTimeout(timeout);
      if (client) {
        const open = client;
        if (session !== null) {
          // Best effort; closing the client ends the plugin process anyway.
          await Promise.race([
            open.callTool({ name: SYNC_ABORT_TOOL, arguments: { session } }).catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, 200).unref()),
          ]);
        }
        await open.close().catch(() => {});
      }
    }
  };
}

export type PluginBridge = ReturnType<typeof createPluginBridge>;
