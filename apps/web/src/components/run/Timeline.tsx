import { useTranslation } from 'react-i18next';
import type { TimelineItem } from '../../runs/timeline.ts';
import { useSystemText } from '../system-text.tsx';
import { formatTime } from '../card/actor.ts';
import { Glyph } from '../Glyph.tsx';
import { MarkdownView } from '../MarkdownEditor.tsx';
import { StatusBadge } from './StatusBadge.tsx';

const show = (value: unknown) =>
  typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '');

/** The most telling part of a tool input, shown while the call is folded. */
function summary(input: unknown): string {
  if (typeof input === 'string') return input;
  if (!input || typeof input !== 'object') return '';
  const fields = input as Record<string, unknown>;
  for (const key of ['command', 'file_path', 'path', 'pattern', 'url', 'query']) {
    if (typeof fields[key] === 'string') return fields[key];
  }
  return '';
}

function Block({ title, text }: { title: string; text: string }) {
  return (
    <div>
      <p className="text-xs text-muted">{title}</p>
      <pre className="max-h-72 overflow-auto rounded-control bg-bg p-2 text-xs break-words whitespace-pre-wrap">
        {text}
      </pre>
    </div>
  );
}

function Item({ item }: { item: TimelineItem }) {
  const { t } = useTranslation('runs');
  const translate = useSystemText();
  switch (item.kind) {
    case 'message':
      return (
        <div className={`rounded-control p-3 ${item.role === 'user' ? 'bg-brand-tint' : 'bg-bg'}`}>
          <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted">
            <Glyph name={item.role === 'user' ? 'User' : 'Bot'} size={15} />
            {t(`role.${item.role}`)} · {formatTime(item.at)}
          </p>
          <MarkdownView text={item.text} />
        </div>
      );
    case 'tool':
      return (
        <details className="group rounded-control border border-border bg-surface">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3">
            <span className="max-w-1/2 font-mono text-sm font-medium">{item.tool}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">
              {summary(item.input)}
            </span>
            {item.result?.isError && (
              <span className="shrink-0 text-xs text-danger">{t('tool.failed')}</span>
            )}
            {!item.result && <span className="shrink-0 text-xs text-muted">…</span>}
            <span className="text-muted group-open:rotate-180">
              <Glyph name="ChevronDown" size={16} />
            </span>
          </summary>
          <div className="flex flex-col gap-2 px-3 pb-3">
            {item.input !== undefined && <Block title={t('tool.input')} text={show(item.input)} />}
            {item.result && <Block title={t('tool.output')} text={show(item.result.output)} />}
          </div>
        </details>
      );
    case 'status':
      return (
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <StatusBadge status={item.status} reason={item.reason} past />
          <span className="text-muted">{formatTime(item.at)}</span>
          {/* A cancel stores who did it; that is no reason to read. */}
          {item.reason && item.status !== 'cancelled' && (
            <span className="break-all text-muted">
              {translate(item.system)?.text ??
                t(`reason.${item.reason}`, { defaultValue: item.reason })}
            </span>
          )}
        </p>
      );
    case 'log':
      return (
        <p
          className={`font-mono text-xs break-words whitespace-pre-wrap ${
            item.level === 'error'
              ? 'text-danger'
              : item.level === 'warn'
                ? 'text-warning'
                : 'text-muted'
          }`}
        >
          {translate(item.system)?.text ?? item.message}
        </p>
      );
    case 'note':
      return (
        <p className="text-sm text-muted">
          {t(`note.${item.type}`, {
            name:
              item.type === 'approval'
                ? t(`approval.${item.name}`, { defaultValue: item.name })
                : item.name,
          })}
        </p>
      );
  }
}

export function Timeline({ items }: { items: TimelineItem[] }) {
  const { t } = useTranslation('runs');
  return (
    <ol aria-label={t('events.title')} className="run-timeline">
      {items.map((item) => (
        <li key={item.seq} data-event={item.kind}>
          <Item item={item} />
        </li>
      ))}
    </ol>
  );
}
