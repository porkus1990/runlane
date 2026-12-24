/** Hints for the agent of a working run, and the ones that still wait (`runs/messages.ts`). */
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { isFinalStatus, RUN_MESSAGE_MAX_CHARS, type RunMessage } from '@runlane/shared';
import { api, errorText } from '../../lib/api.ts';
import { meQuery } from '../../lib/auth.ts';
import type { RunSummary } from '../../runs/api.ts';
import { Button } from '../Button.tsx';
import { Recovery } from '../Recovery.tsx';

/** Statuses in which an agent works or is about to; a waiting run takes an answer instead. */
const WORKING = ['queued', 'claimed', 'preparing', 'running'];

export function RunHints({
  run,
  edit,
  taskPath,
  onStarted,
}: {
  run: RunSummary;
  /** `false` shows the waiting hints only. */
  edit: boolean;
  /** Link to the task, where an interrupted run is checked. */
  taskPath?: string;
  /** "Jetzt umsteuern" created a new run. */
  onStarted?: (run: RunSummary) => void;
}) {
  const { t } = useTranslation('runs');
  const client = useQueryClient();
  const [text, setText] = useState('');
  const owner = useQuery(meQuery).data?.role === 'owner';
  const list = useQuery({
    // Under `runs`, so every run change reloads it.
    queryKey: ['runs', 'messages', run.id, run.status],
    queryFn: () =>
      api<{ messages: RunMessage[]; waiting_for_check: boolean }>(`/runs/${run.id}/messages`),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['runs'] });
  const send = useMutation({
    mutationFn: (body: { text: string; mode: 'after' | 'now' }) =>
      api<{ message: RunMessage; run: RunSummary | null }>(`/runs/${run.id}/messages`, {
        method: 'POST',
        body,
      }),
    onSuccess: (result, { mode }) => {
      setText('');
      if (mode === 'now' && result.run) onStarted?.(result.run);
    },
    onSettled: refresh,
  });
  const withdraw = useMutation({
    mutationFn: (id: string) => api(`/runs/${run.id}/messages/${id}`, { method: 'DELETE' }),
    onSettled: refresh,
  });
  const pending = list.data?.messages.filter((m) => m.state === 'pending') ?? [];
  const form = edit && WORKING.includes(run.status);
  const submit = (mode: 'after' | 'now') => {
    if (text.trim() && !send.isPending) send.mutate({ text: text.trim(), mode });
  };
  const why = (reason: string) => {
    if (reason.startsWith('hint_')) return t(`hints.reason.${reason}`);
    const [area, name] = reason.split('.');
    return t('hints.reason.other', {
      why: t(`${area}:errors.${name}`, { defaultValue: reason }),
    });
  };

  if (!form && !pending.length && !list.data?.waiting_for_check && !list.error) return null;
  return (
    <div className="flex flex-col gap-3">
      {list.data?.waiting_for_check && (
        <p role="status" className="text-sm text-warning">
          {t('hints.waitingForCheck')}{' '}
          {taskPath && (
            <Link to={taskPath} search={{ edit: true }} className="underline">
              {t('hints.openTask')}
            </Link>
          )}
        </p>
      )}
      {form && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            submit('after');
          }}
        >
          <textarea
            aria-label={t('hints.label')}
            placeholder={t('hints.label')}
            rows={2}
            maxLength={RUN_MESSAGE_MAX_CHARS}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="field-sizing-content min-h-16 w-full rounded-control border border-border bg-bg p-3"
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={send.isPending || !text.trim()}>
              {t('hints.after')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={send.isPending || !text.trim() || run.status !== 'running'}
              onClick={() => submit('now')}
            >
              {t('hints.now')}
            </Button>
          </div>
          <p className="text-xs text-muted">
            {t('hints.explain')}{' '}
            {run.executor !== 'fake' && t(owner ? 'hints.youConfirm' : 'hints.ownerReleases')}
          </p>
        </form>
      )}
      {!!pending.length && (
        <section aria-label={t('hints.waitingTitle')} className="flex flex-col gap-2">
          <h4 className="text-sm font-semibold">{t('hints.waitingTitle')}</h4>
          <ul className="flex flex-col gap-2">
            {pending.map((message) => (
              <li
                key={message.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded-control border border-border p-3"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className="text-sm break-words whitespace-pre-wrap">{message.body}</p>
                  <p className="text-xs text-muted">
                    {message.reason && isFinalStatus(run.status)
                      ? why(message.reason)
                      : t('hints.nextRun')}
                  </p>
                </div>
                {edit && (
                  <Button
                    variant="ghost"
                    disabled={withdraw.isPending}
                    aria-label={t('hints.withdrawNamed', { text: message.body.slice(0, 80) })}
                    onClick={() => withdraw.mutate(message.id)}
                  >
                    {t('hints.withdraw')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {list.error && <Recovery error={list.error} />}
      {send.error && <Recovery error={send.error} />}
      {withdraw.error && (
        <p role="alert" className="text-sm text-danger">
          {errorText(t, withdraw.error)}
        </p>
      )}
    </div>
  );
}
