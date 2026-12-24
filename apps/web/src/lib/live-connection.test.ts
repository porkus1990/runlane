import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  BACKOFF_MAX_MS,
  CONNECT_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
  backoffDelay,
  connectLive,
  type AuthProbe,
  type LiveStatus,
  type SourceLike,
} from './live-connection.ts';
import { bannerFor } from './connection-status.ts';

class FakeSource implements SourceLike {
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  closed = false;
  close() {
    this.closed = true;
  }
  send(data: string) {
    this.onmessage?.({ data } as MessageEvent<string>);
  }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(probeResult: AuthProbe = 'unreachable') {
  const sources: FakeSource[] = [];
  const statuses: LiveStatus[] = [];
  const data: unknown[] = [];
  const state = {
    probe: probeResult,
    unauthorized: 0,
    reconnected: 0,
    onData: (v: unknown) => void data.push(v),
  };
  const connection = connectLive({
    open: () => {
      const source = new FakeSource();
      sources.push(source);
      return source;
    },
    onData: (v) => state.onData(v),
    onStatus: (s) => statuses.push(s),
    onReconnected: () => state.reconnected++,
    probe: () => Promise.resolve(state.probe),
    onUnauthorized: () => state.unauthorized++,
    random: () => 1,
  });
  return { sources, statuses, data, state, connection };
}

test('backoff grows exponentially, is capped at 30 s and jittered', () => {
  expect(backoffDelay(0, () => 1)).toBe(1000);
  expect(backoffDelay(1, () => 1)).toBe(2000);
  expect(backoffDelay(2, () => 0)).toBe(2000);
  expect(backoffDelay(50, () => 1)).toBe(BACKOFF_MAX_MS);
  expect(backoffDelay(50, () => 0)).toBe(BACKOFF_MAX_MS / 2);
});

test('network failure shows reconnecting, retries with backoff and recovers', async () => {
  const { sources, statuses, state } = setup();
  sources[0]!.onopen?.(new Event('open'));
  sources[0]!.onerror?.(new Event('error'));
  expect(sources[0]!.closed).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(statuses).toEqual(['open', 'reconnecting']);
  await vi.advanceTimersByTimeAsync(999);
  expect(sources).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(sources).toHaveLength(2);
  // second failure waits longer
  sources[1]!.onerror?.(new Event('error'));
  await vi.advanceTimersByTimeAsync(1999);
  expect(sources).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(sources).toHaveLength(3);
  sources[2]!.onopen?.(new Event('open'));
  expect(statuses.at(-1)).toBe('open');
  expect(state.reconnected).toBe(1);
});

test('401 redirects once and stops reconnecting', async () => {
  const { sources, state, statuses } = setup('unauthorized');
  sources[0]!.onerror?.(new Event('error'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(state.unauthorized).toBe(1);
  expect(sources).toHaveLength(1);
  expect(statuses.at(-1)).toBe('closed');
});

test('403 stops reconnecting and reports denied', async () => {
  const { sources, state, statuses } = setup('forbidden');
  sources[0]!.onerror?.(new Event('error'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(state.unauthorized).toBe(0);
  expect(sources).toHaveLength(1);
  expect(statuses.at(-1)).toBe('denied');
});

test('a missing target stops the retries without reporting a refusal', async () => {
  const { sources, state, statuses } = setup('gone');
  sources[0]!.onerror?.(new Event('error'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(state.unauthorized).toBe(0);
  expect(sources).toHaveLength(1);
  expect(statuses.at(-1)).toBe('closed');
  expect(bannerFor(statuses.slice(-1))).toBe('none');
});

test('invalid JSON is discarded and counted, valid messages still arrive', () => {
  const { sources, data, connection } = setup();
  sources[0]!.send('{not json');
  sources[0]!.send('{"a":1}');
  expect(data).toEqual([{ a: 1 }]);
  expect(connection.discarded()).toBe(1);
});

test('a throwing data handler does not break the connection', () => {
  const { sources, state, connection } = setup();
  state.onData = () => {
    throw new Error('boom');
  };
  sources[0]!.send('{}');
  sources[0]!.send('{}');
  expect(connection.discarded()).toBe(2);
});

test('close stops timers and ignores late probe results', async () => {
  const { sources, connection } = setup();
  sources[0]!.onerror?.(new Event('error'));
  connection.close();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sources).toHaveLength(1);
});

test('banner shows only for lost or denied connections', () => {
  expect(bannerFor(['open', 'connecting', 'closed'])).toBe('none');
  expect(bannerFor(['open', 'reconnecting'])).toBe('lost');
  expect(bannerFor(['reconnecting', 'denied'])).toBe('denied');
});

// Behind a proxy a restarting server answers 502, or the request just hangs.
test('a connection that never answers is given up and tried again', async () => {
  const { sources } = setup('ok');
  await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS + BACKOFF_MAX_MS);
  expect(sources.length).toBeGreaterThan(1);
  expect(sources[0]!.closed).toBe(true);
});

test('a hanging session check does not stop the retries', async () => {
  const sources: FakeSource[] = [];
  connectLive({
    open: () => {
      const source = new FakeSource();
      sources.push(source);
      return source;
    },
    onData: () => undefined,
    probe: () => new Promise<AuthProbe>(() => undefined),
    onUnauthorized: () => undefined,
    random: () => 1,
  });
  sources[0]!.onerror!(new Event('error'));
  await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 1000);
  expect(sources).toHaveLength(2);
});

test('the first open after failures also reloads what was missed', async () => {
  const { sources, state } = setup();
  sources[0]!.onerror!(new Event('error'));
  await vi.advanceTimersByTimeAsync(1000);
  sources[1]!.onopen!(new Event('open'));
  expect(state.reconnected).toBe(1);
});
