import { useState, type FormEvent } from 'react';
import { Button } from '../Button.tsx';

/** A text field with its send button: answer to a question, feedback for a rework. */
export function TextAction({
  label,
  submit,
  pending,
  onSubmit,
}: {
  label: string;
  submit: string;
  pending: boolean;
  onSubmit: (text: string, done: () => void) => void;
}) {
  const [text, setText] = useState('');
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim()) onSubmit(text.trim(), () => setText(''));
  };
  return (
    <form onSubmit={send} className="flex flex-col gap-2">
      <textarea
        aria-label={label}
        placeholder={label}
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="field-sizing-content min-h-20 w-full rounded-control border border-border bg-bg p-3"
      />
      <Button type="submit" className="self-start" disabled={pending || !text.trim()}>
        {submit}
      </Button>
    </form>
  );
}
