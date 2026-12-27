import type { z } from 'zod';
import type {
  AddCommentInput,
  AddCommentResult,
  BoardPage,
  ChangeResult,
  ConnectorCapability,
  ConnectorDescription,
  ListBoardsInput,
  PullInput,
  PullPage,
  PushInput,
  WebhookRequest,
  WebhookVerdict,
} from './schemas.ts';
import { CONNECTOR_CAPABILITIES } from './schemas.ts';

/** Longest state `probe` may return. */
export const PROBE_STATE_MAX = 1024;

/** Logger without secrets: connectors pass only ids, counts and codes, never credentials or item texts. */
export interface ConnectorLogger {
  debug(message: string, fields?: Record<string, string | number | boolean>): void;
  info(message: string, fields?: Record<string, string | number | boolean>): void;
  warn(message: string, fields?: Record<string, string | number | boolean>): void;
  error(message: string, fields?: Record<string, string | number | boolean>): void;
}

/**
 * Everything a connector may use. Nothing else: no own network access, no environment, no files, no global clock.
 * Every call gets a fresh context.
 */
export interface ConnectorContext {
  /** Provided fetcher (pinned connections, timeouts); the only way to reach the network. */
  readonly fetch: typeof fetch;
  /** Credentials of the chosen connection: an opaque object, only passed on to the fetcher's requests. */
  readonly credentials: Readonly<Record<string, unknown>>;
  readonly logger: ConnectorLogger;
  /** Clock; use instead of `Date.now()`. */
  readonly now: () => Date;
  /** Cancellation and deadline. Pass to `fetch` and stop work when aborted. */
  readonly signal: AbortSignal;
}

/**
 * A connector instance bound to a validated configuration. Methods throw only `SyncError` and return data that
 * matches the schemas in `schemas.ts` (the engine validates and rejects anything else).
 */
export interface Connector {
  describe(): ConnectorDescription;
  listBoards(input: ListBoardsInput, ctx: ConnectorContext): Promise<BoardPage>;
  pull(input: PullInput, ctx: ConnectorContext): Promise<PullPage>;
  /**
   * Optional, not a capability: a cheap answer to "did anything change?" for the whole source. Returns an opaque
   * state (at most `PROBE_STATE_MAX` characters) that is different whenever `listBoards` or `pull` may answer
   * differently, or `null` if the connector cannot tell right now. The engine only compares it with the previous
   * one, every few seconds: one small request, no paging, no side effects, and nothing that `pull` relies on
   * (cursor, ETag) may be used up. Throws `SyncError` like every other method. Connectors without it are read
   * on their schedule only.
   */
  probe?(ctx: ConnectorContext): Promise<string | null>;
  /** Capability `push`. One result per change, same order. */
  push?(input: PushInput, ctx: ConnectorContext): Promise<ChangeResult[]>;
  /** Capability `comments`. */
  addComment?(input: AddCommentInput, ctx: ConnectorContext): Promise<AddCommentResult>;
  /** Capability `webhook`. Must not throw for an invalid signature, but return `valid: false`. */
  verifyWebhook?(request: WebhookRequest, ctx: ConnectorContext): Promise<WebhookVerdict>;
}

/**
 * Connector definition: the configuration schema plus a factory. `create` validates the configuration and throws
 * `SyncError('invalid_config', ...)` if it does not fit.
 */
export interface ConnectorFactory<C = unknown> {
  readonly configSchema: z.ZodType<C>;
  create(config: unknown): Connector;
}

const REQUIRED_METHODS: Record<ConnectorCapability, keyof Connector | null> = {
  pull: null,
  push: 'push',
  comments: 'addComment',
  webhook: 'verifyWebhook',
  delete: null,
};

/** Capabilities that are declared but have no matching method, or methods without a declared capability. */
export function capabilityMismatches(connector: Connector): string[] {
  const declared = new Set(connector.describe().capabilities);
  const problems: string[] = [];
  for (const cap of CONNECTOR_CAPABILITIES) {
    const method = REQUIRED_METHODS[cap];
    if (!method) continue;
    const has = typeof connector[method] === 'function';
    if (declared.has(cap) && !has) problems.push(`${cap}: declared but ${method}() is missing`);
    if (!declared.has(cap) && has) problems.push(`${cap}: ${method}() exists but is not declared`);
  }
  if (!declared.has('pull')) problems.push('pull: every connector must declare pull');
  return problems;
}
