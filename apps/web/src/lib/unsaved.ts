/** Notices typed text in a form that was neither sent nor stored, before a panel drops it. */
import { useEffect, useState, type RefObject } from 'react';

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const valueOf = (control: Control) =>
  control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')
    ? String(control.checked)
    : control.value;

/**
 * Typed text, and any field of a form that waits for its button. A select or checkbox outside a
 * form applies at once, search boxes hold nothing worth keeping, persisted fields survive.
 */
const tracked = (target: EventTarget | null): target is Control => {
  const control =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement;
  if (!control || target.type === 'search' || target.hasAttribute('data-persisted')) return false;
  return (
    !!target.closest('form') ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && !['checkbox', 'radio'].includes(target.type))
  );
};

/** Returns a check: is there a changed, still shown field inside `root`? */
export function useUnsavedInput(root: RefObject<HTMLElement | null>): () => boolean {
  const state = useState(() => new Map<Control, string>())[0];
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const remember = (event: Event) => {
      if (tracked(event.target) && !state.has(event.target))
        state.set(event.target, valueOf(event.target));
    };
    element.addEventListener('focusin', remember);
    return () => element.removeEventListener('focusin', remember);
  }, [root, state]);
  return () =>
    [...state].some(([control, initial]) => control.isConnected && valueOf(control) !== initial);
}
