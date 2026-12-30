import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { meQuery } from '../../lib/auth.ts';
import type { ApiCard } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { Select } from '../Select.tsx';
import { canReview } from './Review.tsx';

interface Preview {
  tested?: boolean;
  requireChecks?: boolean;
  /** What the agent says is still open on the card. */
  missing?: string;
  url: string;
  title: string;
  base: string;
  head: string;
  sha: string;
  checks: 'success' | 'pending' | 'failure' | 'none' | 'not_run';
}

/** Merges the open pull request of a card after one confirmation; only the owner may do that. */
export function MergeButton({
  card,
  className = '',
}: {
  card: Pick<ApiCard, 'id' | 'pr'> & { archived?: boolean };
  className?: string;
}) {
  const { t } = useTranslation('runs');
  const owner = useQuery(meQuery).data?.role === 'owner';
  const [open, setOpen] = useState(false);
  if (!owner || !card.pr || !canReview(card)) return null;
  return (
    <>
      <Button variant="secondary" className={className} onClick={() => setOpen(true)}>
        {t('pr.merge')}
      </Button>
      {open && <MergeDialog cardId={card.id} pr={card.pr} onClose={() => setOpen(false)} />}
    </>
  );
}

export function MergeDialog({
  cardId,
  pr,
  onClose,
}: {
  cardId: string;
  pr: NonNullable<ApiCard['pr']>;
  onClose: () => void;
}) {
  const { t } = useTranslation('runs');
  const client = useQueryClient();
  const [method, setMethod] = useState('merge');
  const path = `/cards/${cardId}/pull-request/merge`;
  const preview = useQuery({
    queryKey: ['merge-preview', cardId, pr.url],
    queryFn: () => api<Preview>(path),
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  const info = preview.isFetching ? undefined : preview.data;
  // GitHub did not check and the agent's tests were not green: the owner decides knowingly.
  const unchecked = info?.checks === 'not_run' && !info.tested;
  const merge = useMutation({
    mutationFn: ({ url, sha, base, checks }: Preview) =>
      api(path, {
        method: 'POST',
        body: { url, sha, base, checks, method, ...(unchecked ? { unchecked: true } : {}) },
      }),
    onSuccess: async () => {
      await Promise.all(
        ['board', 'card', 'projects'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
      onClose();
    },
  });
  const error = merge.error ?? (preview.isFetching ? null : preview.error);
  const blocked =
    !info ||
    merge.isError ||
    info.checks === 'failure' ||
    info.checks === 'pending' ||
    (info.checks === 'none' && info.requireChecks !== false);
  return (
    <Dialog title={t('pr.confirm', { number: pr.number })} onClose={onClose}>
      {preview.isFetching && <p role="status">{t('pr.loading')}</p>}
      {info && (
        <div className="flex min-w-0 flex-col gap-3 [overflow-wrap:anywhere]">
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
          {info.missing && (
            <p className="line-clamp-6 text-sm">{t('pr.missing', { missing: info.missing })}</p>
          )}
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
        </div>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {blocked ? (
          <Button
            variant="secondary"
            disabled={preview.isFetching}
            onClick={() => {
              merge.reset();
              void preview.refetch();
            }}
          >
            {t('pr.recheck')}
          </Button>
        ) : (
          <Button className="brand" disabled={merge.isPending} onClick={() => merge.mutate(info)}>
            {t(merge.isPending ? 'pr.merging' : unchecked ? 'pr.submitUnchecked' : 'pr.submit')}
          </Button>
        )}
        <Button variant="ghost" disabled={merge.isPending} onClick={onClose}>
          {t('pr.cancel')}
        </Button>
      </div>
    </Dialog>
  );
}
