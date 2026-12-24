import { useSyncExternalStore } from 'react';
import { dayKey } from './due.ts';

/** One timer for all subscribers: hundreds of cards must not each run their own. */
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
const notify = () => listeners.forEach((listener) => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    timer = setInterval(notify, 60_000);
    // A sleeping tab or phone wakes up on another day.
    document.addEventListener('visibilitychange', notify);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', notify);
  };
}

/** The local day, renewed after midnight. */
export const useToday = (): string => useSyncExternalStore(subscribe, () => dayKey(new Date()));
