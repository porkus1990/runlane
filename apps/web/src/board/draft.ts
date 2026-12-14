/** A form value that saves on blur and follows changes of others while it is not being edited. */
import { useEffect, useRef, useState } from 'react';

export function useDraft(value: string, save: (next: string) => void) {
  const [state, setState] = useState({ base: value, draft: value });
  if (state.base !== value) {
    setState({ base: value, draft: state.draft === state.base ? value : state.draft });
  }

  const latest = useRef({ state, save });
  useEffect(() => {
    latest.current = { state, save };
  });
  const commit = () => {
    const { state, save } = latest.current;
    if (state.draft === state.base) return;
    latest.current = { save, state: { base: state.draft, draft: state.draft } };
    save(state.draft);
  };
  const commitRef = useRef(commit);
  // Closing the panel unmounts fields without a blur event.
  useEffect(() => {
    const flush = commitRef.current;
    return () => flush();
  }, []);

  return {
    value: state.draft,
    set: (draft: string) => setState((s) => ({ ...s, draft })),
    commit,
    reset: () => setState((s) => ({ ...s, draft: s.base })),
  };
}
