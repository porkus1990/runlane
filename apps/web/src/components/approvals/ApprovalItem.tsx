import { useQuery } from '@tanstack/react-query';
import { meQuery } from '../../lib/auth.ts';
import { formatDateTime } from '../../i18n/format.ts';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDecide, useResume, type ApiApproval } from '../../approvals/api.ts';
import { localizedRequest } from '../../approvals/localized.ts';
import { edited, preview, type Preview } from '../../approvals/preview.ts';
import { errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Glyph } from '../Glyph.tsx';
import { ApprovalPreview } from './ApprovalPreview.tsx';

const control = 'w-full min-w-0 rounded-control border border-border bg-surface px-3 py-2';

function EditField({
  label,
  value,
  rows,
  onChange,
}: {
  label: string;
  value: string;
  rows: number;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {rows > 1 ? (
        <textarea
          id={id}
          rows={rows}
          className={control}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          id={id}
          className={`min-h-11 ${control}`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

/** What "Ändern" offers: the shown fields, or the whole call as JSON. */
function initialValues(shown: Preview, request: Record<string, unknown>) {
  if (typeof request.tool !== 'string') return { text: String(request.text ?? '') };
  const input = request.input as Record<string, unknown>;
  if (shown.kind === 'json' || shown.kind === 'diff') {
    return { json: JSON.stringify(input, null, 2) };
  }
  const entries = [
    ...shown.fields.filter((field) => !field.readOnly),
    ...(shown.body ? [shown.body] : []),
  ];
  return Object.fromEntries(entries.map((f) => [f.key, f.value])) as Record<string, string>;
}

/** One request with its preview and the three answers. */
export function ApprovalItem({
  approval,
  link,
  noResume = false,
}: {
  approval: ApiApproval;
  link?: boolean;
  noResume?: boolean;
}) {
  const { t, i18n } = useTranslation('approvals');
  const { request: stored } = approval;
  const request = localizedRequest(stored, t, i18n.resolvedLanguage ?? i18n.language);
  const shown = preview(request);
  const isCall = typeof request.tool === 'string';
  const input = (isCall ? request.input : {}) as Record<string, unknown>;
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState(false);
  const fourEyesId = useId();
  const decide = useDecide(approval.id);
  const owner = useQuery(meQuery).data?.role === 'owner' || approval.can_decide;
  const resume = useResume(approval.id);
  const title = String(request.title ?? request.tool ?? '');
  const error = decide.error ?? resume.error;
  const Heading = link ? 'h2' : 'h3';

  const send = (decision: 'approved' | 'rejected') => {
    let changed: Record<string, unknown> | undefined;
    if (decision === 'approved' && values) {
      try {
        changed =
          'json' in values
            ? (JSON.parse(values.json!) as Record<string, unknown>)
            : edited(isCall ? input : { text: '' }, values);
      } catch {
        setInvalid(true);
        return;
      }
    }
    setInvalid(false);
    decide.mutate({
      decision,
      hash: String(request.hash ?? ''),
      note: note.trim() || null,
      ...(changed ? { input: changed } : {}),
    });
  };

  return (
    <article
      aria-label={`${approval.card.ref}: ${title}`}
      className="approval-item flex min-w-0 flex-col gap-4 rounded-panel border border-border bg-surface p-4 wrap-anywhere sm:p-5"
    >
      <header className="flex min-w-0 items-start gap-3 border-b border-border pb-4">
        <span className="mt-0.5 inline-grid size-9 shrink-0 place-items-center rounded-[11px] bg-[var(--warm)] text-muted">
          <Glyph
            name={
              approval.kind === 'merge'
                ? 'GitMerge'
                : approval.kind === 'send'
                  ? 'Send'
                  : 'ShieldCheck'
            }
          />
        </span>
        <div className="min-w-0">
          <Heading className="text-[17px] font-semibold tracking-tight">
            {t(`kind.${approval.kind}`)}: {title}
          </Heading>
          {link && (
            <Link
              to={`/tasks/${approval.project.slug}/${approval.card.ref}`}
              search={{ edit: true }}
              className="mt-1 inline-flex items-center gap-1.5 text-[13px] text-muted hover:underline"
            >
              <span>
                {approval.card.ref} · {approval.card.title}
              </span>
              <Glyph name="ArrowUpRight" size={14} />
            </Link>
          )}
        </div>
      </header>
      {values && approval.status === 'pending' && owner ? (
        <div className="flex flex-col gap-2">
          {Object.entries(values).map(([key, value]) => (
            <EditField
              key={key}
              label={
                key === 'json'
                  ? t('field.call')
                  : t(`field.${shown.fields.find((f) => f.key === key)?.label ?? 'body'}`)
              }
              rows={key === 'json' || key === 'text' ? 10 : key === shown.body?.key ? 8 : 1}
              value={value}
              onChange={(next) => setValues({ ...values, [key]: next })}
            />
          ))}
          {Object.keys(shown.rest).length > 0 && !('json' in values) && (
            <ApprovalPreview preview={{ ...shown, fields: [], body: null }} />
          )}
        </div>
      ) : (
        <ApprovalPreview preview={shown} />
      )}
      {invalid && approval.status === 'pending' && owner && (
        <p role="alert" className="text-danger">
          {t('invalidJson')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      {approval.status === 'pending' && owner ? (
        <>
          {approval.expires_at && (
            <p className="flex items-center gap-2 text-xs text-muted">
              <Glyph name="Clock3" size={14} />
              {t('expires', { time: formatDateTime(approval.expires_at) })}
            </p>
          )}
          <input
            aria-label={t('note')}
            placeholder={t('note')}
            className={`min-h-11 ${control}`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {approval.four_eyes_blocked && (
            <p id={fourEyesId} className="text-sm text-warning">
              {t('fourEyesBlocked')}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              className="max-sm:w-full"
              disabled={decide.isPending}
              aria-disabled={approval.four_eyes_blocked || undefined}
              aria-describedby={approval.four_eyes_blocked ? fourEyesId : undefined}
              onClick={() => (approval.four_eyes_blocked ? undefined : send('approved'))}
            >
              {values ? t('approveChanged') : t('approve')}
            </Button>
            <Button
              className="max-sm:flex-1"
              variant="secondary"
              disabled={decide.isPending}
              onClick={() => {
                setInvalid(false);
                setValues(values ? null : initialValues(shown, request));
              }}
            >
              {values ? t('discard') : t('edit')}
            </Button>
            <Button
              className="max-sm:flex-1"
              variant="secondary"
              disabled={decide.isPending}
              onClick={() => send('rejected')}
            >
              {t('reject')}
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-muted">
            {approval.status === 'pending'
              ? t('runs:status.awaiting_approval')
              : t(`status.${approval.status}`)}
            {approval.note ? `: ${approval.note}` : ''}
          </p>
          {approval.paused && owner && !noResume && (
            <Button disabled={resume.isPending} onClick={() => resume.mutate()}>
              {t('resume')}
            </Button>
          )}
        </div>
      )}
    </article>
  );
}
