import { Glyph } from './Glyph.tsx';
import {
  createContext,
  useContext,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
} from 'react';
import { useTranslation } from 'react-i18next';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { safeUrl } from '../lib/safe-url.ts';
import { useDraft, type SaveDraft } from '../board/draft.ts';
import { DraftNotice } from './card/DraftNotice.tsx';

const Checklist = createContext<{ text: string; onCheck?: ((value: string) => void) | undefined }>({
  text: '',
});

function CheckItem({
  index,
  checked,
  children,
  ...props
}: ComponentProps<'li'> & { index: number; checked: boolean }) {
  const { text, onCheck } = useContext(Checklist);
  // Shown at once; the server value takes over when it changes.
  const [state, setState] = useState({ base: checked, shown: checked });
  if (state.base !== checked) setState({ base: checked, shown: checked });
  return (
    <li {...props} className="tk-check">
      <input
        id={'accept-' + index}
        aria-labelledby={'criterion-' + index}
        type="checkbox"
        checked={state.shown}
        onChange={() => {
          setState((s) => ({ ...s, shown: !checked }));
          onCheck?.(text.slice(0, index) + (checked ? ' ' : 'x') + text.slice(index + 1));
        }}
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
}

function ListItem({ node, children, ...props }: ComponentProps<'li'> & ExtraProps) {
  const { text, onCheck } = useContext(Checklist);
  // Change the marker at the original Markdown offset. Nested lists,
  // links, whitespace and duplicate labels stay intact.
  const offset = node?.position?.start.offset;
  const marker =
    onCheck &&
    offset !== undefined &&
    props.className?.includes('task-list-item') &&
    text.slice(offset).match(/^(?:[-+*]|\d+[.)])\s+\[([ xX])\]/);
  if (!marker || offset === undefined) return <li {...props}>{children}</li>;
  return (
    <CheckItem {...props} index={offset + marker[0].length - 2} checked={marker[1] !== ' '}>
      {children}
    </CheckItem>
  );
}

// Defined once: a new component type per render would rebuild the list and drop the focus.
const COMPONENTS: Components = {
  li: ListItem,
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
  // Remote images would tell their host who is reading the card.
  img: ({ node: _node, src, alt }) => (
    <a href={String(src ?? '')} target="_blank" rel="noreferrer">
      {alt || String(src ?? '')}
    </a>
  ),
};

/** Rendered Markdown. Raw HTML is not rendered, so agent and imported texts are harmless. */
export function MarkdownView({
  text,
  onCheck,
}: {
  text: string;
  onCheck?: ((value: string) => void) | undefined;
}) {
  return (
    <div className="markdown">
      <Checklist value={{ text, onCheck }}>
        <Markdown remarkPlugins={[remarkGfm]} urlTransform={safeUrl} components={COMPONENTS}>
          {text}
        </Markdown>
      </Checklist>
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
  draftKey,
  view: View = MarkdownView,
}: {
  /** Keeps unsaved text across reloads. */
  draftKey?: string;
  /** Shows the text while it is not edited. */
  view?: ComponentType<{ text: string; onCheck?: ((value: string) => void) | undefined }>;
  compact?: boolean;
  checklist?: boolean;
  label: string;
  value: string;
  onSave: SaveDraft;
}) {
  const { t } = useTranslation('card');
  const id = useId();
  const draft = useDraft(value, onSave, draftKey);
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
                <span aria-hidden="true">{tool.icon}</span>
              </button>
            ))}
          </div>
          <textarea
            id={id}
            ref={area}
            autoFocus
            data-persisted={draftKey ? true : undefined}
            rows={8}
            value={draft.value}
            onChange={(event) => draft.set(event.target.value)}
            className="field-sizing-content max-h-[60dvh] min-h-40 w-full rounded-control border border-border bg-bg p-3 font-mono text-sm"
          />
        </div>
      ) : draft.value ? (
        <div id={id} className="rounded-control border border-border p-3">
          <View
            text={draft.value}
            onCheck={
              checklist
                ? (next) => {
                    draft.set(next);
                    draft.commit();
                  }
                : undefined
            }
          />
        </div>
      ) : (
        <p id={id} className="text-sm text-muted">
          {t('editor.empty')}
        </p>
      )}
      {draft.unsaved && <DraftNotice onSave={draft.commit} onDiscard={draft.discard} />}
    </div>
  );
}
