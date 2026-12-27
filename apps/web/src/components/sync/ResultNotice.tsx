import { useEffect, useRef } from 'react';

/** Success message that takes the focus: the buttons that led to it are gone by then. */
export function ResultNotice({ message }: { message: string | null }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (message) ref.current?.focus();
  }, [message]);
  return (
    <p
      ref={ref}
      role="status"
      tabIndex={-1}
      className={message ? 'text-sm text-success' : 'sr-only'}
    >
      {message}
    </p>
  );
}
