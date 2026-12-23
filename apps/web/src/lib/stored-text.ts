import { useState } from 'react';
import { readDraft, writeDraft } from './draft-store.ts';

/** A text that is sent with a button and survives reloads until it arrived. */
export function useStoredText(key: string) {
  const read = () => ({ key, text: readDraft(key)?.draft ?? '' });
  const [state, setState] = useState(read);
  if (state.key !== key) setState(read());
  // Storage is written here and not in a state updater: that one is skipped once the form closed.
  const set = (text: string) => {
    writeDraft(key, { draft: text, base: '' });
    setState({ key, text });
  };
  return [state.text, set] as const;
}
