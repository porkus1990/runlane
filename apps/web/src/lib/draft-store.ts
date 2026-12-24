/**
 * Unsaved input, kept in `sessionStorage` so that failed saves, reloads and closed panels do not
 * lose it. `base` is the stored value the text was typed on; it detects changes of others.
 */
import { clearUnsent } from './unsent-comment.ts';

export interface StoredDraft {
  draft: string;
  base: string;
}

const PREFIX = 'runlane:draft:';

const storage = (): Storage | null => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

export function readDraft(key: string): StoredDraft | null {
  try {
    const value: unknown = JSON.parse(storage()?.getItem(PREFIX + key) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { draft, base } = value as Record<string, unknown>;
    return typeof draft === 'string' && typeof base === 'string' ? { draft, base } : null;
  } catch {
    return null;
  }
}

/** A draft equal to its base is nothing to keep. */
export function writeDraft(key: string, value: StoredDraft): void {
  try {
    if (value.draft === value.base) storage()?.removeItem(PREFIX + key);
    else storage()?.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Full or blocked storage: the text still lives in the component.
  }
}

export function removeDraft(key: string): void {
  try {
    storage()?.removeItem(PREFIX + key);
  } catch {
    /* see above */
  }
}

type Reset = (text: string) => void;
const listeners = new Map<string, Set<Reset>>();

/** Lets a mounted field follow a decision taken elsewhere, e.g. in the conflict view. */
export function onDraftReset(key: string, listener: Reset): () => void {
  const set = listeners.get(key) ?? new Set<Reset>();
  listeners.set(key, set.add(listener));
  return () => void set.delete(listener);
}

export function resetDraft(key: string, text: string): void {
  removeDraft(key);
  listeners.get(key)?.forEach((listener) => listener(text));
}

/** On sign-out nothing typed may stay behind for the next user of this tab or browser. */
export function clearDrafts(): void {
  clearUnsent();
  const store = storage();
  if (!store) return;
  for (const key of Object.keys(store)) if (key.startsWith(PREFIX)) store.removeItem(key);
}
