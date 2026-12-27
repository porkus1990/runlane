import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Segment } from '../../sync/diff.ts';

/** Value text is shown as plain text only (never as markup), long lines wrap. */
export function ValueBox({
  label,
  value,
  note,
  segments,
}: {
  label: string;
  value: string | null;
  note?: string;
  /** The same text split into unchanged and changed parts; the changed ones are highlighted. */
  segments?: Segment[] | undefined;
}) {
  const { t } = useTranslation('sync');
  const box = useRef<HTMLPreElement>(null);
  // Brings the first changed spot into the visible part of the box.
  useEffect(() => {
    const mark = box.current?.querySelector('mark');
    if (box.current && mark) box.current.scrollTop = Math.max(0, mark.offsetTop - 24);
  }, [value]);
  return (
    <div className="min-w-0 flex-1">
      <h6 className="text-xs font-semibold text-muted">{label}</h6>
      {value === null ? (
        <p className="text-sm text-warning">{note}</p>
      ) : (
        <pre
          ref={box}
          tabIndex={0}
          aria-label={label}
          className="relative max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-control bg-surface-2 p-2 text-sm"
        >
          {value === ''
            ? t('conflicts.empty')
            : segments
              ? segments.map((part, i) =>
                  part.changed ? (
                    <mark key={i} className="rounded-sm bg-accent/25 text-inherit underline">
                      {part.text}
                    </mark>
                  ) : (
                    part.text
                  ),
                )
              : value}
        </pre>
      )}
    </div>
  );
}
