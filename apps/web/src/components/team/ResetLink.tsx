import { useMutation } from '@tanstack/react-query';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../Button.tsx';
import { api, errorText } from '../../lib/api.ts';

/** Owner action: creates a one-time reset link for a member and shows it exactly once. */
export function ResetLink({ memberId, name }: { memberId: string; name: string }) {
  const { t } = useTranslation('settings');
  const id = useId();
  const issue = useMutation({
    mutationFn: () => api<{ url: string }>(`/team/${memberId}/reset-link`, { method: 'POST' }),
    gcTime: 0,
  });
  return (
    <div className="grid gap-2">
      <Button
        variant="secondary"
        aria-label={t('team.resetLinkFor', { name })}
        disabled={issue.isPending}
        onClick={() => issue.mutate()}
      >
        {t('team.resetLink')}
      </Button>
      {issue.error && (
        <p role="alert" className="text-danger">
          {errorText(t, issue.error)}
        </p>
      )}
      {issue.data && (
        <div className="grid gap-1.5" role="status">
          <label htmlFor={id} className="text-sm font-medium">
            {t('team.resetLinkLabel')}
          </label>
          <input
            id={id}
            readOnly
            value={issue.data.url}
            aria-describedby={`${id}-note`}
            onFocus={(event) => event.currentTarget.select()}
            className="min-h-11 w-full min-w-0 rounded-control border border-border bg-bg px-3 text-sm"
          />
          <p id={`${id}-note`} className="text-sm text-muted">
            {t('team.resetLinkNote')}
          </p>
        </div>
      )}
    </div>
  );
}
