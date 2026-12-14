import { useTranslation } from 'react-i18next';
import type { Preview } from '../../approvals/preview.ts';

const lineClass = (line: string) =>
  line.startsWith('+') ? 'text-success' : line.startsWith('-') ? 'text-danger' : '';

/** Exactly what is going to happen. */
export function ApprovalPreview({ preview }: { preview: Preview }) {
  const { t } = useTranslation('approvals');
  const { kind, fields, body, rest } = preview;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {fields.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {fields.map((field) => (
            <div key={field.key} className="contents">
              <dt className="text-sm text-muted">{t(`field.${field.label}`)}</dt>
              <dd className="min-w-0 break-words whitespace-pre-wrap">{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {body && kind === 'diff' && (
        <pre className="overflow-x-auto rounded-control bg-surface-2 p-3 font-mono text-sm">
          {body.value.split('\n').map((line, index) => (
            <span key={index} className={`block ${lineClass(line)}`}>
              {line || ' '}
            </span>
          ))}
        </pre>
      )}
      {body && kind !== 'diff' && (
        <p className="rounded-control bg-surface-2 p-3 break-words whitespace-pre-wrap">
          {body.value}
        </p>
      )}
      {Object.keys(rest).length > 0 && (
        <div>
          <p className="text-sm text-muted">{t(kind === 'json' ? 'field.call' : 'field.more')}</p>
          <pre className="rounded-control bg-surface-2 p-3 font-mono text-sm break-words whitespace-pre-wrap">
            {JSON.stringify(rest, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
