/** Aggregated live-connection state for the banner; one entry per live source. */
import { useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import type { LiveStatus } from './live-connection.ts';

export type Banner = 'none' | 'offline' | 'lost' | 'denied';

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

/** Revoked access first; without a network a lost live connection is only its consequence. */
export function rank(live: Banner, online: boolean): Banner {
  return live !== 'denied' && !online ? 'offline' : live;
}

export function useConnectionBanner(): Banner {
  const live = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => 'none' as const,
  );
  const online = useSyncExternalStore(
    (listener) => onlineManager.subscribe(listener),
    () => onlineManager.isOnline(),
    () => true,
  );
  return rank(live, online);
}
