import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiCard } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Select } from '../Select.tsx';

interface Preview {
  tested?: boolean;
  requireChecks?: boolean;
  url: string;
  title: string;
  base: string;
  head: string;
  sha: string;
  checks: 'success' | 'pending' | 'failure' | 'none' | 'not_run';
}

export function MergeButton({ cardId, pr }: { cardId: string; pr: NonNullable<ApiCard['pr']> }) {
  const { t } = useTranslation('runs');
  const client = useQueryClient();
  const [method, setMethod] = useState('merge');
  const path = `/cards/${cardId}/pull-request/merge`;
  const preview = useMutation({ mutationFn: () => api<Preview>(path) });
  const merge = useMutation({
    mutationFn: ({ url, sha, base, checks }: Preview) =>
      api(path, { method: 'POST', body: { url, sha, base, checks, method } }),
    onSuccess: () =>
      Promise.all(
        ['board', 'card', 'projects'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      ),
  });
  const info = preview.data;
  const error = preview.error ?? merge.error;
  const start = () => {
    merge.reset();
    preview.mutate();
  };
  if (merge.isSuccess)
    return (
      <span role="status" className="text-success">
        {t('pr.merged')}
      </span>
    );
  return (
    <>
      {!info && (
        <Button disabled={preview.isPending} onClick={start}>
          {t(preview.isPending ? 'pr.loading' : 'pr.merge')}
        </Button>
      )}
      {info && (
        <div className="flex w-full min-w-0 flex-col gap-3 rounded-control border border-border bg-bg p-3 [overflow-wrap:anywhere]">
          <h4 className="font-semibold">{t('pr.confirm', { number: pr.number })}</h4>
          <p>{info.title}</p>
          <p className="text-sm">
            {new URL(info.url).pathname.split('/').slice(1, 3).join('/')} · <code>{info.head}</code>{' '}
            → <strong>{info.base}</strong>
          </p>
          <p className={info.checks === 'success' ? 'text-success' : 'text-warning'}>
            <code>{info.sha.slice(0, 8)}</code> ·{' '}
            {info.checks === 'none'
              ? t(info.requireChecks !== false ? 'git:errors.checks_required' : 'pr.noChecks')
              : t(`board:checks.${info.checks}`)}
          </p>
          {info.checks === 'not_run' && (
            <p className="text-sm">{t(info.tested ? 'pr.notRunTested' : 'pr.notRun')}</p>
          )}
          {info.url !== pr.url ? (
            <p role="alert">{t('git:errors.pr_changed')}</p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <Select
                label={t('pr.method')}
                disabled={merge.isPending}
                value={method}
                onChange={(e) => setMethod(e.target.value)}
              >
                {['merge', 'squash', 'rebase'].map((id) => (
                  <option key={id} value={id}>
                    {t(`pr.methods.${id}`)}
                  </option>
                ))}
              </Select>
              {merge.isError ||
              (info.requireChecks !== false && info.checks === 'none') ||
              info.checks === 'failure' ||
              (info.checks === 'not_run' && !info.tested) ||
              info.checks === 'pending' ? (
                <Button onClick={start} variant="secondary">
                  {t('pr.recheck')}
                </Button>
              ) : (
                <Button disabled={merge.isPending} onClick={() => merge.mutate(info)}>
                  {t(merge.isPending ? 'pr.merging' : 'pr.submit')}
                </Button>
              )}
            </div>
          )}
          <Button
            variant="ghost"
            className="self-start"
            disabled={merge.isPending}
            onClick={() => {
              preview.reset();
              merge.reset();
            }}
          >
            {t('pr.cancel')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="w-full text-danger">
          {errorText(t, error)}
        </p>
      )}
    </>
  );
}
