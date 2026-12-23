/** Notice shown after a 403 on a project request; the layout renders it and leaves the project. */
import { useSyncExternalStore } from 'react';

let revoked = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (next === revoked) return;
  revoked = next;
  for (const listener of listeners) listener();
}

export const reportAccessRevoked = () => set(true);
export const dismissAccessRevoked = () => set(false);

export function useAccessRevoked(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => revoked,
    () => false,
  );
}
