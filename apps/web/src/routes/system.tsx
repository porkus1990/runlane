import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { Button } from '../components/Button.tsx';
import { Panel } from '../components/Panel.tsx';
import { api, errorText } from '../lib/api.ts';
import { diagnosticsQuery } from '../system/api.ts';
import { Update } from '../system/Update.tsx';

function System() {
  const { t, i18n } = useTranslation('system');
  const snapshot = useQuery(diagnosticsQuery);
  const report = useMutation({ mutationFn: () => api('/diagnostics/export') });
  const locale = i18n.resolvedLanguage;
  const time = (value: string | null) =>
    value ? new Date(value).toLocaleString(locale) : t('unknown');
  const bytes = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const data = snapshot.data;
  const error = snapshot.error ?? report.error;
  const download = () => {
    const blob = new Blob([JSON.stringify(report.data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'werkbank-diagnostics.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="min-w-0 wrap-anywhere text-2xl font-semibold">{t('title')}</h1>
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/welcome/verify" className="text-accent underline">
            {t('onboarding:open')}
          </Link>
          <Button disabled={snapshot.isFetching} onClick={() => void snapshot.refetch()}>
            {t('refresh')}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      <Update />
      {snapshot.isPending && <p role="status">{t('common:loading')}</p>}
      {data && (
        <>
          <p className="text-sm text-muted">{t('checked', { time: time(data.checkedAt) })}</p>
          <Panel>
            <h2 className="mb-3 font-semibold">{t('installation')}</h2>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  ['version', data.system.version],
                  ['node', data.system.node],
                  ['platform', [data.system.platform, data.system.environment].join(' · ')],
                  ['db', t('state.' + data.system.db)],
                  ['git', data.system.gitVersion ?? t('state.' + data.system.git)],
                  [
                    'space',
                    data.system.freeBytes === null
                      ? null
                      : bytes.format(data.system.freeBytes / 1024 ** 3) + ' GiB',
                  ],
                  ['backup', t('state.' + data.system.backupState)],
                  ['lastBackup', time(data.system.lastBackupAt)],
                ] as const
              ).map(([field, value]) => (
                <div key={field} className="min-w-0">
                  <dt className="text-sm text-muted">{t(field)}</dt>
                  <dd className="break-words">{value ?? t('unknown')}</dd>
                </div>
              ))}
            </dl>
          </Panel>
          <Panel>
            <h2 className="mb-3 font-semibold">{t('agents')}</h2>
            <ul className="space-y-2">
              {data.agents.map((agent) => (
                <li key={agent.executor}>
                  <strong>
                    {t('card:agent.names.' + agent.executor, { defaultValue: agent.executor })}
                  </strong>
                  <p className="text-sm text-muted">
                    {t('reachability', agent)} · {t('login.' + agent.login)}
                  </p>
                </li>
              ))}
            </ul>
            <Link className="mt-3 inline-block text-accent underline" to="/agents">
              {t('openAgents')}
            </Link>
          </Panel>
          <Panel>
            <h2 className="mb-3 font-semibold">{t('runs')}</h2>
            {data.runs24h ? (
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {Object.entries(data.runs24h).map(([status, count]) => (
                  <div key={status}>
                    <dt className="wrap-anywhere">{t('runs:status.' + status)}</dt>
                    <dd>{count}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>{t('unknown')}</p>
            )}
            {data.notices.length > 0 && (
              <ul className="mt-4 list-disc space-y-1 pl-5 text-warning">
                {data.notices.map((notice) => (
                  <li key={notice}>
                    {t('notice.' + notice, { defaultValue: t('notice.partial') })}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel className="flex flex-col items-start gap-3">
            <h2 className="font-semibold">{t('report')}</h2>
            <p className="text-sm text-muted">{t('reportHint')}</p>
            <Button variant="secondary" disabled={report.isPending} onClick={() => report.mutate()}>
              {t('preview')}
            </Button>
            {report.isSuccess && (
              <>
                <pre className="max-h-80 w-full overflow-auto whitespace-pre-wrap break-all rounded-control bg-bg p-3 text-xs">
                  {JSON.stringify(report.data, null, 2)}
                </pre>
                <Button onClick={download}>{t('download')}</Button>
              </>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}

export default defineRoute({ path: '/system', component: System });
