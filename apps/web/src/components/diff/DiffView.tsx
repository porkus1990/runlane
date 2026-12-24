/**
 * The changes of a run with comments on single lines. Paths and lines come from the agent: they
 * are only ever rendered as text, with invisible and direction-changing characters made visible.
 */
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { RunStatus } from '@runlane/shared';
import type { LineComment, NumberedLine, RunDiffView } from '@runlane/shared/run-diff';
import { api } from '../../lib/api.ts';
import { readDraft, removeDraft, writeDraft } from '../../lib/draft-store.ts';
import type { RunSummary } from '../../runs/api.ts';
import { Button } from '../Button.tsx';
import { Glyph } from '../Glyph.tsx';
import { Recovery } from '../Recovery.tsx';
import './diff.css';

type File = NonNullable<RunDiffView['diff']>['files'][number];
const MAX_COMMENTS = 50;
/** Lines of the files that start open, and lines added per "show more". */
const FIRST_LINES = 500;
const PAGE = 300;
const CHUNK = 100;

/** Control and format characters; tabs and the joiner of emoji stay. */
const HIDDEN = /(?![\t\u200D])[\p{Cc}\p{Cf}\u2028\u2029]/gu;
const visible = (text: string) =>
  text.replace(
    HIDDEN,
    (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`,
  );

const place = (c: Pick<LineComment, 'file' | 'side' | 'line'>) =>
  JSON.stringify([c.file, c.side, c.line]);

function restore(key: string): LineComment[] {
  try {
    const value: unknown = JSON.parse(readDraft(key)?.draft ?? '[]');
    return Array.isArray(value) ? (value as LineComment[]) : [];
  } catch {
    return [];
  }
}

const lineCount = (file: File) => file.hunks.reduce((sum, h) => sum + h.lines.length, 0);

function initiallyOpen(files: File[], commented: Set<string>): Set<string> {
  const open = new Set<string>();
  let lines = 0;
  for (const file of files) {
    lines += Math.min(lineCount(file), PAGE);
    if (commented.has(file.path) || (lines <= FIRST_LINES && open.size < 20)) open.add(file.path);
  }
  if (!open.size && files[0]) open.add(files[0].path);
  return open;
}

interface Editing {
  /** `null`: this view cannot send comments. */
  change: ((comment: LineComment) => void) | null;
  active: string | null;
  activate: (key: string | null) => void;
  full: boolean;
}

function Note({
  comment,
  editing,
}: {
  comment: LineComment;
  editing: Editing & { change: (comment: LineComment) => void };
}) {
  const { t } = useTranslation('changes');
  const key = place(comment);
  const open = editing.active === key;
  const label = t('note', { file: visible(comment.file), line: comment.line });
  return (
    <div className="rld-note">
      {open ? (
        <textarea
          autoFocus
          aria-label={label}
          placeholder={t('placeholder')}
          maxLength={2000}
          rows={3}
          value={comment.text}
          onChange={(e) => editing.change({ ...comment, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' && !(e.key === 'Enter' && (e.ctrlKey || e.metaKey))) return;
            e.preventDefault();
            e.stopPropagation();
            editing.activate(null);
          }}
        />
      ) : (
        <button type="button" className="rld-text" onClick={() => editing.activate(key)}>
          <Glyph name="MessageCircle" size={15} />
          <span>{comment.text}</span>
        </button>
      )}
      <div className="rld-actions">
        {open && (
          <button type="button" className="btn" onClick={() => editing.activate(null)}>
            {t('done')}
          </button>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => {
            editing.change({ ...comment, text: '' });
            editing.activate(null);
          }}
        >
          {t('remove')}
        </button>
      </div>
    </div>
  );
}

function Line({
  file,
  line,
  comment,
  editing,
}: {
  file: string;
  line: NumberedLine;
  comment: LineComment | undefined;
  editing: Editing;
}) {
  const { t } = useTranslation('changes');
  const side = line.kind === '-' ? 'old' : 'new';
  const number = (side === 'old' ? line.old : line.new)!;
  const at = { file, side, line: number } as const;
  const key = place(at);
  const { change } = editing;
  const allowed = change && (comment || !editing.full);
  const open = () => editing.activate(key);
  const numbers = (
    <>
      <span className="rld-old">{line.old}</span>
      <span className="rld-new">{line.new}</span>
    </>
  );
  const kind = line.kind === '+' ? ' add' : line.kind === '-' ? ' del' : '';
  const shown = comment && (comment.text || editing.active === key);
  return (
    <>
      <div
        className={'rld-line' + kind + (allowed ? ' can' : '')}
        onClick={allowed ? () => !window.getSelection()?.toString() && open() : undefined}
      >
        {allowed ? (
          <button
            type="button"
            className="rld-no"
            aria-label={t(side === 'old' ? 'lineOld' : 'lineNew', { line: number })}
          >
            {numbers}
          </button>
        ) : (
          <span className="rld-no">{numbers}</span>
        )}
        <code>
          <b>{line.kind === '-' ? '−' : line.kind}</b>
          {visible(line.text)}
        </code>
      </div>
      {change && (shown || editing.active === key) && (
        <Note comment={comment ?? { ...at, text: '' }} editing={{ ...editing, change }} />
      )}
    </>
  );
}

const FileBody = memo(function FileBody({
  file,
  comments,
  editing,
}: {
  file: File;
  comments: Map<string, LineComment>;
  editing: Editing;
}) {
  const { t } = useTranslation('changes');
  // Far enough to show every line that has a comment.
  const [limit, setLimit] = useState(() => {
    let index = 0;
    let last = 0;
    for (const hunk of file.hunks)
      for (const l of hunk.lines) {
        index++;
        const side = l.kind === '-' ? 'old' : 'new';
        const line = (side === 'old' ? l.old : l.new)!;
        if (comments.has(place({ file: file.path, side, line }))) last = index;
      }
    return Math.max(PAGE, last);
  });
  const total = lineCount(file);
  const reason = file.omitted
    ? t(file.omitted === 'too_large' ? 'tooLarge' : 'limit')
    : file.binary
      ? t('binary')
      : !file.hunks.length
        ? t('noContent')
        : null;
  if (reason) return <p className="rld-empty">{reason}</p>;

  let left = limit;
  const rows: ReactNode[] = [];
  file.hunks.forEach((hunk, h) => {
    if (left <= 0) return;
    const lines = hunk.lines.slice(0, left);
    left -= lines.length;
    // Marks the gap between two parts of a file.
    if (h > 0 || hunk.header)
      rows.push(
        <p key={'h' + h} className="rld-hunk">
          ⋯ {visible(hunk.header)}
        </p>,
      );
    // Chunks let the browser skip what is off screen.
    for (let from = 0; from < lines.length; from += CHUNK)
      rows.push(
        <div key={h + ':' + from} className="rld-chunk">
          {lines.slice(from, from + CHUNK).map((line, i) => (
            <Line
              key={i}
              file={file.path}
              line={line}
              comment={comments.get(
                place({
                  file: file.path,
                  side: line.kind === '-' ? 'old' : 'new',
                  line: (line.kind === '-' ? line.old : line.new)!,
                }),
              )}
              editing={editing}
            />
          ))}
        </div>,
      );
  });
  return (
    <div className="rld-body">
      {rows}
      {total > limit && (
        <button type="button" className="btn rld-showmore" onClick={() => setLimit(limit + PAGE)}>
          {t('showMore', { count: Math.min(PAGE, total - limit) })}
        </button>
      )}
    </div>
  );
});

function MergeCommand({ command }: { command: string }) {
  const { t } = useTranslation('changes');
  const [notice, setNotice] = useState<'copied' | 'copyFailed'>();
  return (
    <div className="rld-merge">
      <p>{t('merge')}</p>
      <code>{command}</code>
      <button
        type="button"
        className="btn"
        onClick={() =>
          void (async () => {
            try {
              await navigator.clipboard.writeText(command);
              setNotice('copied');
            } catch {
              setNotice('copyFailed');
            }
          })()
        }
      >
        {t('copy')}
      </button>
      <span role="status">{notice && t(notice)}</span>
    </div>
  );
}

interface Props {
  runId: string;
  status: RunStatus;
  canComment: boolean;
  onStarted?: ((run: RunSummary) => void) | undefined;
  /** Checked right before sending; throwing stops it. */
  beforeSend?: (() => Promise<void>) | undefined;
  /** Shown instead if there is nothing to show. */
  fallback?: ReactNode;
}

function Changes({
  diff,
  runId,
  canComment,
  onStarted,
  beforeSend,
}: Props & { diff: NonNullable<RunDiffView['diff']> }) {
  const { t } = useTranslation('changes');
  const client = useQueryClient();
  const draft = 'diff:' + runId;
  const [comments, setComments] = useState(() => new Map(restore(draft).map((c) => [place(c), c])));
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(() =>
    initiallyOpen(diff.files, new Set([...comments.values()].map((c) => c.file))),
  );
  const sections = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    const written = [...comments.values()].filter((c) => c.text);
    if (written.length) writeDraft(draft, { draft: JSON.stringify(written), base: '[]' });
    else removeDraft(draft);
  }, [comments, draft]);

  const change = useCallback((comment: LineComment) => {
    setComments((current) => {
      const next = new Map(current);
      if (comment.text) next.set(place(comment), comment);
      else next.delete(place(comment));
      return next;
    });
  }, []);
  const ready = [...comments.values()].filter((c) => c.text.trim());
  const editing: Editing = {
    change: canComment ? change : null,
    active,
    activate: setActive,
    full: comments.size >= MAX_COMMENTS,
  };

  const send = useMutation({
    mutationFn: async () => {
      await beforeSend?.();
      return api<{ run: RunSummary }>(`/runs/${runId}/rework`, {
        method: 'POST',
        body: { comments: ready },
      });
    },
    onSuccess: ({ run }) => {
      removeDraft(draft);
      setComments(new Map());
      onStarted?.(run);
    },
    onSettled: () =>
      Promise.all(
        ['runs', 'board', 'card', 'projects'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });

  const toggle = (path: string, show = !open.has(path)) =>
    setOpen((current) => {
      const next = new Set(current);
      if (show) next.add(path);
      else next.delete(path);
      return next;
    });
  const additions = diff.files.reduce((sum, f) => sum + f.additions, 0);
  const deletions = diff.files.reduce((sum, f) => sum + f.deletions, 0);
  if (!diff.files.length) return <p className="rld-empty">{t('unchanged')}</p>;

  return (
    <>
      <p className="rld-summary">
        {t('summary', { count: diff.files.length + diff.more })}
        <b className="rld-plus">+{additions}</b>
        <b className="rld-minus">−{deletions}</b>
      </p>
      <ul className="rld-list" aria-label={t('files')}>
        {diff.files.map((file) => (
          <li key={file.path}>
            <button
              type="button"
              onClick={() => {
                toggle(file.path, true);
                sections.current.get(file.path)?.scrollIntoView({ block: 'start' });
              }}
            >
              <span>{visible(file.path)}</span>
              <b className="rld-plus">+{file.additions}</b>
              <b className="rld-minus">−{file.deletions}</b>
            </button>
          </li>
        ))}
      </ul>
      {!!diff.more && <p className="rld-empty">{t('more', { count: diff.more })}</p>}
      {diff.files.map((file) => (
        <section
          key={file.path}
          className="rld-file"
          ref={(element) => {
            if (element) sections.current.set(file.path, element);
            else sections.current.delete(file.path);
          }}
        >
          <button
            type="button"
            className="rld-head"
            aria-expanded={open.has(file.path)}
            onClick={() => toggle(file.path)}
          >
            <Glyph name={open.has(file.path) ? 'ChevronDown' : 'ChevronRight'} size={16} />
            <span className="rld-path">
              {file.old_path && <>{visible(file.old_path)} → </>}
              {visible(file.path)}
            </span>
            <span className="rld-status">{t('status.' + file.status)}</span>
            <b className="rld-plus">+{file.additions}</b>
            <b className="rld-minus">−{file.deletions}</b>
          </button>
          {open.has(file.path) && <FileBody file={file} comments={comments} editing={editing} />}
        </section>
      ))}
      {canComment && comments.size > 0 && (
        <div className="rld-send">
          {send.error && <Recovery error={send.error} />}
          {editing.full && <p role="status">{t('max', { count: MAX_COMMENTS })}</p>}
          <Button disabled={send.isPending || !ready.length} onClick={() => send.mutate()}>
            <Glyph name="Send" size={16} />
            {t('rework', { count: ready.length })}
          </Button>
          <Button
            variant="secondary"
            disabled={send.isPending}
            onClick={() => {
              setComments(new Map());
              setActive(null);
            }}
          >
            {t('discard')}
          </Button>
        </div>
      )}
    </>
  );
}

export default function DiffView(props: Props) {
  const { t } = useTranslation('changes');
  const { runId, status, fallback } = props;
  const query = useQuery({
    queryKey: ['run-diff', runId, status],
    queryFn: () => api<RunDiffView>(`/runs/${runId}/diff`),
    staleTime: Infinity,
  });
  if (query.isPending) return <p role="status">{t('common:loading')}</p>;
  const data = query.data;
  if (fallback !== undefined && !data?.diff) return <>{fallback}</>;
  if (!data) return <Recovery error={query.error} readAgain={() => void query.refetch()} />;
  return (
    <div className="rld">
      {data.branch && (
        <p className="rld-branch">
          <Glyph name="GitBranch" size={15} />
          {t('branch')} <code>{data.branch}</code>
        </p>
      )}
      {data.merge_command && <MergeCommand command={data.merge_command} />}
      {data.diff ? (
        <Changes {...props} diff={data.diff} />
      ) : (
        <p className="rld-empty">{t('none')}</p>
      )}
    </div>
  );
}
