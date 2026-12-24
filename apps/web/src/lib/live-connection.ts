/**
 * Controlled SSE connection: reconnects with exponential backoff and jitter (cap 30 s),
 * tells a lost session (401) and revoked access (403) apart from a network failure,
 * and isolates message and handler failures. The server protocol is unchanged.
 */
export type LiveStatus = 'connecting' | 'open' | 'reconnecting' | 'denied' | 'closed';
/** `gone`: there is nothing to follow any more, which is no matter of access. */
export type AuthProbe = 'ok' | 'unauthorized' | 'forbidden' | 'gone' | 'unreachable';

export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_MAX_MS = 30_000;
/** A proxy may hold a request open without ever answering; both waits are bounded. */
export const CONNECT_TIMEOUT_MS = 20_000;
export const PROBE_TIMEOUT_MS = 10_000;

/** Delay before reconnect attempt `attempt` (0-based): 50-100 % of min(cap, base * 2^attempt). */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempt, 20));
  return Math.round(ceiling * (0.5 + random() * 0.5));
}

export type SourceLike = {
  onopen: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<string>) => void) | null;
  close(): void;
};

export type LiveOptions = {
  open: () => SourceLike;
  /** Called for every parsed JSON message; an exception is swallowed and counted. */
  onData: (data: unknown) => void;
  onStatus?: (status: LiveStatus) => void;
  /** Called on every successful open after the first one (events may have been missed). */
  onReconnected?: () => void;
  probe: () => Promise<AuthProbe>;
  onUnauthorized: () => void;
  random?: () => number;
};

export type LiveConnection = {
  close(): void;
  /** Messages discarded because they were not valid JSON or their handler threw. */
  readonly discarded: () => number;
};

export function connectLive(options: LiveOptions): LiveConnection {
  const random = options.random ?? Math.random;
  let source: SourceLike | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  /** Set once events may have been missed: after an open connection or a failed attempt. */
  let missed = false;
  let stopped = false;
  let discarded = 0;
  let status: LiveStatus = 'connecting';

  const setStatus = (next: LiveStatus) => {
    if (next === status) return;
    status = next;
    options.onStatus?.(next);
  };

  const drop = () => {
    clearTimeout(watchdog);
    if (!source) return;
    source.onopen = source.onerror = source.onmessage = null;
    source.close();
    source = null;
  };

  const stop = (next: LiveStatus) => {
    stopped = true;
    clearTimeout(timer);
    drop();
    setStatus(next);
  };

  const start = () => {
    if (stopped) return;
    const current = options.open();
    source = current;
    current.onopen = () => {
      if (stopped || source !== current) return;
      attempt = 0;
      setStatus('open');
      clearTimeout(watchdog);
      if (missed) {
        try {
          options.onReconnected?.();
        } catch {
          discarded++;
        }
      }
      missed = true;
    };
    current.onmessage = (message) => {
      if (stopped) return;
      let data: unknown;
      try {
        data = JSON.parse(message.data);
      } catch {
        discarded++;
        return;
      }
      try {
        options.onData(data);
      } catch {
        discarded++;
      }
    };
    current.onerror = () => {
      if (stopped || source !== current) return;
      fail();
    };
    watchdog = setTimeout(() => source === current && fail(), CONNECT_TIMEOUT_MS);
  };

  const fail = () => {
    missed = true;
    // Close the browser's own retry and decide ourselves.
    drop();
    setStatus('reconnecting');
    let limit: ReturnType<typeof setTimeout> | undefined;
    const bounded = Promise.race([
      options.probe(),
      new Promise<AuthProbe>((resolve) => {
        limit = setTimeout(() => resolve('unreachable'), PROBE_TIMEOUT_MS);
      }),
    ]);
    void bounded
      .catch((): AuthProbe => 'unreachable')
      .then((result) => {
        clearTimeout(limit);
        if (stopped) return;
        if (result === 'unauthorized') {
          stop('closed');
          options.onUnauthorized();
        } else if (result === 'forbidden') {
          stop('denied');
        } else if (result === 'gone') {
          stop('closed');
        } else {
          timer = setTimeout(start, backoffDelay(attempt++, random));
        }
      });
  };

  start();
  return {
    close: () => stop('closed'),
    discarded: () => discarded,
  };
}

/** Probe the session with a cheap authenticated request. */
export async function probeSession(): Promise<AuthProbe> {
  try {
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    if (response.status === 401) return 'unauthorized';
    if (response.status === 403) return 'forbidden';
    return 'ok';
  } catch {
    return 'unreachable';
  }
}
