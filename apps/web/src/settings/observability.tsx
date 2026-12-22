import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { Select } from '../components/Select.tsx';
import { api, errorText } from '../lib/api.ts';
import { isPractice } from '../lib/practice.ts';

type Target = {
  project: string;
  name: string;
  service: string;
  prometheus: string[];
  grafana: string[];
};
type Series = {
  state: 'available' | 'missing';
  latest: number | null;
  points: { time: number; value: number | null }[];
};
const metrics = ['queued', 'duration', 'failures', 'runners', 'backup', 'costCoverage', 'recovery'];

function Observability() {
  const { t, i18n } = useTranslation('observability');
  const [project, setProject] = useState('');
  const [range, setRange] = useState('1h');
  const [metric, setMetric] = useState('queued');
  const list = useQuery({
    queryKey: ['observability'],
    queryFn: () => api<{ targets: Target[] }>('/observability'),
    enabled: !isPractice,
    retry: false,
  });
  const target = list.data?.targets.find((item) => item.project === project);
  const series = useQuery({
    queryKey: ['observability', project, 'prometheus', range, metric],
    queryFn: () =>
      api<Series>(`/observability/${project}/prometheus?range=${range}&metric=${metric}`),
    enabled: Boolean(target?.prometheus.length),
    retry: false,
  });
  const dashboard = useQuery({
    queryKey: ['observability', project, 'grafana', range],
    queryFn: () => api<{ href: string }>(`/observability/${project}/grafana?range=${range}`),
    enabled: Boolean(target?.grafana.length),
    retry: false,
  });
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 });
  const timestamp = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'short',
    timeStyle: 'medium',
  });
  const value = (sample: number | null) =>
    sample === null
      ? t('missing')
      : metric === 'backup'
        ? timestamp.format(sample * 1000)
        : number.format(sample);
  if (isPractice) return <p>{t('disabled')}</p>;
  if (list.fetchStatus === 'paused') return <p role="status">{t('offline')}</p>;
  if (list.error)
    return (
      <>
        <p role="alert">{errorText(t, list.error)}</p>
        <Button onClick={() => void list.refetch()}>{t('retry')}</Button>
      </>
    );
  if (!list.data) return <p role="status">{t('common:loading')}</p>;
  if (!list.data.targets.length) return <p>{t('disabled')}</p>;
  return (
    <div className="space-y-4">
      <Select
        label={t('project')}
        value={project}
        onChange={(event) => setProject(event.target.value)}
      >
        <option value="">{t('choose')}</option>
        {list.data.targets.map((item) => (
          <option key={item.project} value={item.project}>
            {item.name} · {item.service}
          </option>
        ))}
      </Select>
      {target && (
        <>
          <Select
            label={t('range')}
            value={range}
            onChange={(event) => setRange(event.target.value)}
          >
            {['1h', '6h', '24h'].map((window) => (
              <option key={window} value={window}>
                {t('ranges.' + window)}
              </option>
            ))}
          </Select>
          {target.prometheus.length > 0 && (
            <section className="space-y-2">
              <h3 className="font-medium">Prometheus</h3>
              <Select
                label={t('metric')}
                value={metric}
                onChange={(event) => setMetric(event.target.value)}
              >
                {metrics.map((name) => (
                  <option key={name} value={name}>
                    {t('metrics.' + name)}
                  </option>
                ))}
              </Select>
              {series.fetchStatus === 'paused' ? (
                <p role="status">{t('offline')}</p>
              ) : series.isFetching ? (
                <p role="status">{t('common:loading')}</p>
              ) : series.error ? (
                <p role="alert">{errorText(t, series.error)}</p>
              ) : (
                series.data && (
                  <>
                    <p role="status">
                      {t('latest')} {value(series.data.latest)}
                    </p>
                    <details>
                      <summary>{t('samples')}</summary>
                      <table className="w-full text-start">
                        <thead>
                          <tr>
                            <th scope="col">{t('time')}</th>
                            <th scope="col">{t('value')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {series.data.points
                            .slice()
                            .reverse()
                            .map((point) => (
                              <tr key={point.time}>
                                <td>{timestamp.format(point.time * 1000)}</td>
                                <td>{value(point.value)}</td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </details>
                  </>
                )
              )}
              <Button disabled={series.isFetching} onClick={() => void series.refetch()}>
                {t('refresh')}
              </Button>
            </section>
          )}
          {target.grafana.length > 0 && (
            <section className="space-y-2">
              <h3 className="font-medium">Grafana</h3>
              {dashboard.fetchStatus === 'paused' ? (
                <p role="status">{t('offline')}</p>
              ) : dashboard.isFetching ? (
                <p role="status">{t('common:loading')}</p>
              ) : dashboard.error ? (
                <>
                  <p role="alert">{errorText(t, dashboard.error)}</p>
                  <Button onClick={() => void dashboard.refetch()}>{t('retry')}</Button>
                </>
              ) : (
                dashboard.data && (
                  <a
                    className="btn"
                    href={dashboard.data.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('dashboard')}
                  </a>
                )
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}

export default defineSection({
  titleKey: 'observability:title',
  order: 24,
  ownerOnly: true,
  component: Observability,
});
