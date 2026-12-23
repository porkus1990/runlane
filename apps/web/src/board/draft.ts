/**
 * A form value that saves on blur and follows changes of others while it is not being edited.
 * The typed text is only given up once the server confirmed it.
 */
import { useEffect, useRef, useState } from 'react';
import { onDraftReset, readDraft, removeDraft, writeDraft } from '../lib/draft-store.ts';

/** `base` is the value the text was typed on. A returned promise confirms or refuses the save. */
export type SaveDraft = (next: string, base: string) => unknown;

export function useDraft(value: string, save: SaveDraft, storageKey?: string) {
  const [state, setState] = useState(() => {
    const stored = storageKey ? readDraft(storageKey) : null;
    return stored && stored.draft !== value
      ? { ...stored, sent: null as string | null, failed: true }
      : { base: value, draft: value, sent: null as string | null, failed: false };
  });
  // While the user's text differs from its base, a new value of others must not replace either:
  // saving then reports the conflict.
  if (state.sent === null && state.base !== value) {
    if (state.draft === state.base || state.draft === value)
      setState({ base: value, draft: value, sent: null, failed: false });
  }

  const latest = useRef({ state, save, value });
  useEffect(() => {
    latest.current = { state, save, value };
  });
  const commit = () => {
    const { state, save, value } = latest.current;
    const { draft, sent } = state;
    const base = sent ?? state.base;
    if (draft === base) return;
    const apply = (next: typeof state) => {
      latest.current = { ...latest.current, state: next };
      setState((current) => ({ ...next, draft: current.draft }));
    };
    // Someone else already stored exactly this text.
    if (sent === null && draft === value) {
      if (storageKey) removeDraft(storageKey);
      return apply({ base: draft, draft, sent: null, failed: false });
    }
    apply({ base: state.base, draft, sent: draft, failed: false });
    const result = save(draft, base);
    const settle = (saved: boolean) => {
      const current = latest.current.state;
      // A newer save is on its way; it decides.
      if (current.sent !== draft) return;
      apply({
        base: saved ? draft : state.base,
        draft: current.draft,
        sent: null,
        failed: !saved,
      });
      if (!saved || !storageKey) return;
      const stored = readDraft(storageKey);
      if (stored) writeDraft(storageKey, { draft: stored.draft, base: draft });
    };
    if (result instanceof Promise)
      result.then(
        () => settle(true),
        () => settle(false),
      );
    else settle(true);
  };
  const commitRef = useRef(commit);
  // Closing the panel unmounts fields without a blur event.
  useEffect(() => {
    const flush = commitRef.current;
    return () => flush();
  }, []);

  useEffect(() => {
    if (!storageKey) return;
    return onDraftReset(storageKey, (text) => {
      const next = { base: text, draft: text, sent: null, failed: false };
      latest.current = { ...latest.current, state: next };
      setState(next);
    });
  }, [storageKey]);

  const set = (draft: string) => {
    const next = { ...latest.current.state, draft };
    latest.current = { ...latest.current, state: next };
    setState(next);
    if (storageKey) writeDraft(storageKey, { draft, base: next.sent ?? next.base });
  };
  return {
    value: state.draft,
    set,
    commit,
    /** A save was refused or the text was restored; typing alone does not count. */
    unsaved: state.failed && state.draft !== state.base,
    reset: () => set(latest.current.state.base),
    discard: () => {
      if (storageKey) removeDraft(storageKey);
      const next = { base: value, draft: value, sent: null, failed: false };
      latest.current = { ...latest.current, state: next };
      setState(next);
    },
  };
}
