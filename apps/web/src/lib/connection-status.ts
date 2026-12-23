/** Aggregated live-connection state for the banner; one entry per live source. */
import { useSyncExternalStore } from 'react';
import type { LiveStatus } from './live-connection.ts';

export type Banner = 'none' | 'lost' | 'denied';

const entries = new Map<string, LiveStatus>();
const listeners = new Set<() => void>();
let current: Banner = 'none';

export function bannerFor(statuses: Iterable<LiveStatus>): Banner {
  let result: Banner = 'none';
  for (const status of statuses) {
    if (status === 'denied') return 'denied';
    if (status === 'reconnecting') result = 'lost';
  }
  return result;
}

export function reportConnection(key: string, status: LiveStatus | null): void {
  if (status === null) entries.delete(key);
  else entries.set(key, status);
  const next = bannerFor(entries.values());
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function useConnectionBanner(): Banner {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => 'none',
  );
}
