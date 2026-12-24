import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { Panel } from '../components/Panel.tsx';
import { StaleSync } from '../components/sync/StaleSync.tsx';
import { api, errorText } from '../lib/api.ts';
import { diagnosticsQuery } from '../system/api.ts';
import { Update } from '../system/Update.tsx';
import '../styles/operations.css';

export default function System() {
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
    anchor.download = 'runlane-diagnostics.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="ops-page">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="ops-title">{t('title')}</h1>
          {data && (
            <p className="mt-2 text-[13px] text-muted">
              {t('checked', { time: time(data.checkedAt) })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/welcome/verify" className="ops-link">
            <Glyph name="ListChecks" size={16} />
            {t('onboarding:open')}
          </Link>
          <Button disabled={snapshot.isFetching} onClick={() => void snapshot.refetch()}>
            <Glyph name="RefreshCw" size={15} />
            {t('refresh')}
          </Button>
        </div>
      </header>
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      {snapshot.isPending && <p role="status">{t('common:loading')}</p>}
      <StaleSync />
      <div className="system-grid">
        {data && (
          <Panel>
            <h2 className="ops-heading">
              <Glyph name="Database" />
              {t('installation')}
            </h2>
            <dl className="ops-facts">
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
                  <dt>{t(field)}</dt>
                  <dd>{value ?? t('unknown')}</dd>
                </div>
              ))}
            </dl>
          </Panel>
        )}
        <Update />
        {data && (
          <>
            <Panel>
              <h2 className="ops-heading">
                <Glyph name="Cpu" />
                {t('agents')}
              </h2>
              <ul className="divide-y divide-border">
                {data.agents.map((agent) => (
                  <li key={agent.executor} className="py-3 first:pt-0">
                    <strong className="font-semibold">
                      {t('card:agent.names.' + agent.executor, { defaultValue: agent.executor })}
                    </strong>
                    <p className="mt-1 text-[13px] text-muted">
                      {t('reachability', agent)} · {t('login.' + agent.login)}
                    </p>
                  </li>
                ))}
              </ul>
              <Link className="ops-link mt-2" to="/agents">
                {t('openAgents')}
                <Glyph name="ArrowRight" size={15} />
              </Link>
            </Panel>
            <Panel>
              <h2 className="ops-heading">
                <Glyph name="Activity" />
                {t('runs')}
              </h2>
              {data.runs24h ? (
                <dl className="ops-facts system-counts">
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
                <ul className="system-notices">
                  {data.notices.map((notice) => (
                    <li key={notice}>
                      <Glyph name="CircleAlert" size={16} />
                      {t('notice.' + notice, {
                        defaultValue: t('notice.partial'),
                        n:
                          notice === 'members_without_access'
                            ? (data.membersWithoutAccess ?? 0)
                            : (data.notificationsFailed24h ?? 0),
                      })}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            {data.storage && (
              <Panel>
                <h2 className="ops-heading">
                  <Glyph name="FileText" />
                  {t('storage')}
                </h2>
                <dl className="ops-facts">
                  {data.storage.map((entry, i) => (
                    <div key={i}>
                      <dt className="wrap-anywhere">{entry.project}</dt>
                      <dd>
                        {t('storageSize', {
                          count: entry.files,
                          mb: new Intl.NumberFormat(i18n.language, {
                            maximumFractionDigits: 1,
                          }).format(entry.bytes / 1024 / 1024),
                        })}
                      </dd>
                    </div>
                  ))}
                </dl>
              </Panel>
            )}
            <Panel className="col-span-full flex flex-col items-start gap-3">
              <h2 className="ops-heading">
                <Glyph name="FileText" />
                {t('report')}
              </h2>
              <p className="text-sm text-muted">{t('reportHint')}</p>
              <Button
                variant="secondary"
                disabled={report.isPending}
                onClick={() => report.mutate()}
              >
                <Glyph name="Eye" size={16} />
                {t('preview')}
              </Button>
              {report.isSuccess && (
                <>
                  <pre className="max-h-80 w-full overflow-auto whitespace-pre-wrap break-all rounded-control bg-bg p-3 text-xs">
                    {JSON.stringify(report.data, null, 2)}
                  </pre>
                  <Button onClick={download}>
                    <Glyph name="ArrowDown" size={16} />
                    {t('download')}
                  </Button>
                </>
              )}
            </Panel>
          </>
        )}
      </div>
    </div>
  );
}
