import { useCallback, useEffect, useRef, useState } from 'react';
import type { NoticeAction } from '../app/notice.ts';

const SHORT_MS = 2800;
/** Long enough to reach the action, also with the keyboard. */
const ACTION_MS = 10_000;

export function useToast() {
  const [notice, setNotice] = useState<{ text: string; action?: NoticeAction | undefined }>({
    text: '',
  });
  const [held, setHeld] = useState(false);
  const show = useCallback((text: string, action?: NoticeAction) => {
    setHeld(false);
    setNotice({ text, action });
  }, []);
  useEffect(() => {
    if (!notice.text || held) return;
    const timeout = setTimeout(() => setNotice({ text: '' }), notice.action ? ACTION_MS : SHORT_MS);
    return () => clearTimeout(timeout);
  }, [notice, held]);
  return { ...notice, show, setHeld };
}

export function Toast({ toast }: { toast: ReturnType<typeof useToast> }) {
  const { text, action, show, setHeld } = toast;
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!action) return;
    // A closing panel can take the focused element with it; then the action gets the focus.
    const timeout = setTimeout(() => {
      if (document.activeElement === document.body) button.current?.focus();
    }, 400);
    return () => clearTimeout(timeout);
  }, [action]);
  return (
    <div
      id="toast"
      className={(text ? 'show' : '') + (action ? ' has-action' : '')}
      aria-live="polite"
      aria-atomic="true"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {text}
      {action && (
        <button
          ref={button}
          type="button"
          onClick={() => {
            show('');
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
