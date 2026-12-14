import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button.tsx';
import { Panel } from '../components/Panel.tsx';
import { api, errorText } from '../lib/api.ts';

interface UpdateStatus {
  installed: string;
  channel: 'off' | 'alpha' | 'stable';
  state: 'disabled' | 'unconfigured' | 'current' | 'available' | 'unknown' | 'failed';
  latest: string | null;
  notes: string | null;
  checkedAt: string | null;
  lastSuccessAt: string | null;
}

const queryKey = ['updates'];
export function Update() {
  const { t, i18n } = useTranslation('update');
  const client = useQueryClient();
  const status = useQuery({ queryKey, queryFn: () => api<UpdateStatus>('/updates') });
  const check = useMutation({
    mutationFn: () => api<UpdateStatus>('/updates/check', { method: 'POST' }),
    onSuccess: (next) => client.setQueryData(queryKey, next),
  });
  const data = status.data;
  const error = status.error ?? check.error;

  return (
    <Panel className="space-y-2">
      <h2 className="font-semibold">{t('title')}</h2>
      {error && <p role="alert">{errorText(t, error)}</p>}
      {status.isPending && <p role="status">{t('common:loading')}</p>}
      {data && (
        <>
          <p>{t('status.' + data.state)}</p>
          <p className="text-sm text-muted">
            {t('installed', { version: data.installed, channel: data.channel })}
          </p>
          {data.latest && <p>{t('latest', { version: data.latest })}</p>}
          {data.checkedAt && (
            <p className="text-sm text-muted">
              {t('checked', {
                time: new Date(data.checkedAt).toLocaleString(i18n.resolvedLanguage),
              })}
            </p>
          )}
          {data.state === 'failed' && data.lastSuccessAt && (
            <p className="text-sm text-muted">
              {t('lastSuccess', {
                time: new Date(data.lastSuccessAt).toLocaleString(i18n.resolvedLanguage),
              })}
            </p>
          )}
          {data.state === 'available' && data.notes?.startsWith('https://') && (
            <a
              className="block text-accent underline"
              href={data.notes}
              rel="noreferrer"
              target="_blank"
            >
              {t('notes')}
            </a>
          )}
          {data.channel !== 'off' && data.state !== 'unconfigured' && (
            <Button variant="secondary" disabled={check.isPending} onClick={() => check.mutate()}>
              {t('check')}
            </Button>
          )}
        </>
      )}
    </Panel>
  );
}
