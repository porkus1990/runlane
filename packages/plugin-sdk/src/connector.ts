/**
 * Plugin side of the sync bridge (SY-9): `defineConnector` for authors, and the handlers `servePlugin` mounts as
 * the internal tools `runlane_sync_*`. A connector sees only its `ConnectorContext`: the `fetch` in it does not
 * touch the network, it asks the server (see `sync-bridge.ts`).
 */
import {
  SyncError,
  connectorDescriptionSchema,
  type Connector,
  type ConnectorContext,
  type ConnectorFactory,
  type ConnectorLogger,
  type SyncErrorKind,
} from '@runlane/sync-sdk';
import {
  SYNC_BRIDGE_LIMITS,
  syncAbortArgsSchema,
  syncResumeArgsSchema,
  syncStartArgsSchema,
  type SyncEvent,
  type SyncMethod,
  type SyncStartArgs,
} from './sync-bridge.ts';

/** Marks a connector factory of a plugin; keeps the types of the configuration. */
export function defineConnector<C>(factory: ConnectorFactory<C>): ConnectorFactory<C> {
  return factory;
}

export type ConnectorMap = Record<string, ConnectorFactory>;

const STDERR_LOGGER: ConnectorLogger = (() => {
  const write =
    (level: string) => (message: string, fields?: Record<string, string | number | boolean>) => {
      process.stderr.write(`[connector] ${level} ${message} ${JSON.stringify(fields ?? {})}\n`);
    };
  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
})();

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError');
}

type ServerAnswer =
  | { response: { status: number; headers: Record<string, string>; body: string } }
  | { failure: 'aborted' | 'failed' | 'too_large' | 'blocked' };

class Session {
  readonly controller = new AbortController();
  private outbox: SyncEvent[] = [];
  private waiting: ((event: SyncEvent) => void) | null = null;
  private pending: ((answer: ServerAnswer) => void) | null = null;
  timer: NodeJS.Timeout | undefined;

  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  emit(event: SyncEvent): void {
    if (this.waiting) {
      const waiting = this.waiting;
      this.waiting = null;
      waiting(event);
    } else this.outbox.push(event);
  }

  next(): Promise<SyncEvent> {
    const event = this.outbox.shift();
    if (event) return Promise.resolve(event);
    return new Promise((resolve) => {
      this.waiting = resolve;
    });
  }

  /** The `fetch` of the context: sends the request to the server and waits for the answer. */
  readonly fetch: typeof fetch = async (input, init) => {
    const signal = this.controller.signal;
    if (signal.aborted) throw abortError();
    const request = new Request(input, init);
    const body = request.body ? await request.text() : null;
    if (signal.aborted || request.signal.aborted) throw abortError();
    const answer = await new Promise<ServerAnswer>((resolve) => {
      this.pending = resolve;
      const onAbort = () => resolve({ failure: 'aborted' });
      signal.addEventListener('abort', onAbort, { once: true });
      request.signal.addEventListener('abort', onAbort, { once: true });
      this.emit({
        kind: 'fetch',
        session: this.id,
        request: {
          url: request.url,
          method: request.method,
          headers: Object.fromEntries(request.headers),
          body,
        },
      });
    });
    this.pending = null;
    if ('failure' in answer) {
      if (answer.failure === 'aborted') throw abortError();
      throw new TypeError(`fetch failed (${answer.failure})`);
    }
    const { status, headers, body: text } = answer.response;
    return new Response([204, 205, 304].includes(status) ? null : text, { status, headers });
  };

  resume(answer: ServerAnswer): boolean {
    const pending = this.pending;
    if (!pending) return false;
    this.pending = null;
    pending(answer);
    return true;
  }

  abort(): void {
    this.controller.abort();
    this.resume({ failure: 'aborted' });
  }
}

function toErrorEvent(error: unknown): SyncEvent {
  if (error instanceof SyncError) {
    return {
      kind: 'error',
      error: {
        kind: error.kind,
        message: error.message.slice(0, 1000),
        ...(error.retryAfterMs !== undefined
          ? { retryAfterMs: Math.round(error.retryAfterMs) }
          : {}),
      },
    };
  }
  // Anything else may carry text of the external system: report a fixed message only.
  const kind: SyncErrorKind = 'permanent';
  return { kind: 'error', error: { kind, message: 'The connector failed unexpectedly.' } };
}

async function invoke(
  connector: Connector,
  method: SyncMethod,
  input: unknown,
  ctx: ConnectorContext,
): Promise<unknown> {
  const missing = () => new SyncError('permanent', `The connector does not support ${method}.`);
  switch (method) {
    case 'describe':
      return connectorDescriptionSchema.parse(connector.describe());
    case 'listBoards':
      return connector.listBoards(input as never, ctx);
    case 'pull':
      return connector.pull(input as never, ctx);
    case 'push':
      if (!connector.push) throw missing();
      return connector.push(input as never, ctx);
    case 'addComment':
      if (!connector.addComment) throw missing();
      return connector.addComment(input as never, ctx);
    case 'verifyWebhook':
      if (!connector.verifyWebhook) throw missing();
      return connector.verifyWebhook(input as never, ctx);
  }
}

/** Handlers for the three bridge tools; each returns the event the server reads. */
export function createConnectorHandlers(connectors: ConnectorMap) {
  const sessions = new Map<string, Session>();

  async function run(session: Session, args: SyncStartArgs): Promise<void> {
    try {
      const factory = connectors[args.connector];
      if (!factory) throw new SyncError('permanent', 'Unknown connector.');
      const connector = factory.create(args.config);
      const ctx: ConnectorContext = {
        fetch: session.fetch,
        credentials: Object.freeze({ ...args.credentials }),
        logger: STDERR_LOGGER,
        now: () => new Date(),
        signal: session.controller.signal,
      };
      const result = await invoke(connector, args.method, args.input, ctx);
      session.emit({ kind: 'done', result: result ?? null });
    } catch (error) {
      session.emit(toErrorEvent(error));
    } finally {
      clearTimeout(session.timer);
      sessions.delete(session.id);
    }
  }

  return {
    async start(raw: unknown): Promise<SyncEvent> {
      const args = syncStartArgsSchema.parse(raw);
      if (sessions.size >= SYNC_BRIDGE_LIMITS.maxSessions) {
        return {
          kind: 'error',
          error: { kind: 'transient', message: 'Too many parallel connector calls.' },
        };
      }
      const session = new Session(crypto.randomUUID());
      sessions.set(session.id, session);
      session.timer = setTimeout(() => session.abort(), args.deadlineMs);
      session.timer.unref();
      void run(session, args);
      return session.next();
    },

    async resume(raw: unknown): Promise<SyncEvent> {
      const args = syncResumeArgsSchema.parse(raw);
      const session = sessions.get(args.session);
      if (!session) {
        return { kind: 'error', error: { kind: 'permanent', message: 'Unknown session.' } };
      }
      const answer: ServerAnswer = args.response
        ? { response: args.response }
        : { failure: args.failure ?? 'failed' };
      if (!session.resume(answer)) {
        return { kind: 'error', error: { kind: 'permanent', message: 'No request is pending.' } };
      }
      return session.next();
    },

    abort(raw: unknown): { aborted: boolean } {
      const { session: id } = syncAbortArgsSchema.parse(raw);
      const session = sessions.get(id);
      session?.abort();
      return { aborted: Boolean(session) };
    },
  };
}
