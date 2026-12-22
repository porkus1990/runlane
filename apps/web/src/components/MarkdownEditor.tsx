import { Glyph } from './Glyph.tsx';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useDraft } from '../board/draft.ts';

/** Rendered Markdown. Raw HTML is not rendered, so agent and imported texts are harmless. */
export function MarkdownView({
  text,
  onCheck,
}: {
  text: string;
  onCheck?: (value: string) => void;
}) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          li: ({ node, children, ...props }) => {
            // Change the marker at the original Markdown offset. Nested lists,
            // links, whitespace and duplicate labels stay intact.
            const offset = node?.position?.start.offset;
            const marker =
              onCheck &&
              offset !== undefined &&
              props.className?.includes('task-list-item') &&
              text.slice(offset).match(/^(?:[-+*]|\d+[.)])\s+\[([ xX])\]/);
            if (!marker || !onCheck || offset === undefined) return <li {...props}>{children}</li>;
            const index = offset + marker[0].length - 2;
            const checked = marker[1] !== ' ';
            return (
              <li {...props} className="tk-check">
                <input
                  id={'accept-' + index}
                  aria-labelledby={'criterion-' + index}
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    onCheck(text.slice(0, index) + (checked ? ' ' : 'x') + text.slice(index + 1))
                  }
                />
                <div
                  id={'criterion-' + index}
                  onClick={(event) => {
                    if (
                      (event.target as HTMLElement).closest('a,button,input,.tk-check') !==
                        event.currentTarget.parentElement ||
                      window.getSelection()?.toString()
                    )
                      return;
                    document.getElementById('accept-' + index)?.click();
                  }}
                >
                  {children}
                </div>
              </li>
            );
          },
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          // Remote images would tell their host who is reading the card.
          img: ({ node: _node, src, alt }) => (
            <a href={String(src ?? '')} target="_blank" rel="noreferrer">
              {alt || String(src ?? '')}
            </a>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

const TOOLS = [
  { key: 'bold', before: '**', after: '**', icon: 'B' },
  { key: 'italic', before: '_', after: '_', icon: 'I' },
  { key: 'code', before: '`', after: '`', icon: '</>' },
  { key: 'link', before: '[', after: '](https://)', icon: '🔗' },
  { key: 'list', before: '- ', after: '', icon: '•' },
  { key: 'task', before: '- [ ] ', after: '', icon: '☐' },
] as const;

/** Text area with a small toolbar and a preview; saves when the field is left. */
export function MarkdownEditor({
  label,
  value,
  onSave,
  compact = false,
  checklist = false,
}: {
  compact?: boolean;
  checklist?: boolean;
  label: string;
  value: string;
  onSave: (next: string) => void;
}) {
  const { t } = useTranslation('card');
  const id = useId();
  const draft = useDraft(value, onSave);
  const [editing, setEditing] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  const checks = checklist
    ? Array.from(draft.value.matchAll(/^\s*(?:[-+*]|\d+[.)])\s+\[([ xX])\](?=\s|$)/gm))
    : [];
  const done = checks.filter((m) => m[1] !== ' ').length;
  const editLabel = editing ? t('editor.preview') : t('editor.edit', { field: label });
  const format = (before: string, after: string) => {
    const field = area.current!;
    const { selectionStart: start, selectionEnd: end } = field;
    const selected = draft.value.slice(start, end);
    draft.set(draft.value.slice(0, start) + before + selected + after + draft.value.slice(end));
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(start + before.length, end + before.length);
    });
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className={compact ? 'tk-section-heading' : 'flex items-center justify-between gap-2'}>
        <label htmlFor={id} className="font-semibold">
          {label}
        </label>
        <button
          type="button"
          aria-label={editLabel}
          title={editLabel}
          className={
            compact
              ? 'cursor-pointer text-accent'
              : 'min-h-11 cursor-pointer rounded-control px-3 text-sm text-accent hover:bg-surface-2'
          }
          onClick={() => {
            if (editing) draft.commit();
            setEditing(!editing);
          }}
        >
          {compact && !editing ? <Glyph name="Pencil" size={15} /> : editLabel}
        </button>
        {!editing && checks.length > 0 && (
          <span className="tk-progress">
            <meter min={0} max={checks.length} value={done} />
            {t('drawer.progress', { done, total: checks.length })}
          </span>
        )}
      </div>
      {editing ? (
        <div
          className="flex flex-col gap-1"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) draft.commit();
          }}
        >
          <div role="toolbar" aria-label={t('editor.toolbar')} className="flex flex-wrap gap-1">
            {TOOLS.map((tool) => (
              <button
                key={tool.key}
                type="button"
                title={t(`editor.${tool.key}`)}
                aria-label={t(`editor.${tool.key}`)}
                className="size-11 cursor-pointer rounded-control border border-border font-medium hover:bg-surface-2"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => format(tool.before, tool.after)}
              >
                {tool.icon}
              </button>
            ))}
          </div>
          <textarea
            id={id}
            ref={area}
            autoFocus
            rows={8}
            value={draft.value}
            onChange={(event) => draft.set(event.target.value)}
            className="field-sizing-content max-h-[60dvh] min-h-40 w-full rounded-control border border-border bg-bg p-3 font-mono text-sm"
          />
        </div>
      ) : draft.value ? (
        <div id={id} className="rounded-control border border-border p-3">
          <MarkdownView text={draft.value} onCheck={checklist ? onSave : undefined} />
        </div>
      ) : (
        <p id={id} className="text-sm text-muted">
          {t('editor.empty')}
        </p>
      )}
    </div>
  );
}
