import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { projectsQuery } from '../board/api.ts';
import { Select } from './Select.tsx';
import { api, errorText } from '../lib/api.ts';

interface Report {
  project: string;
  since: string;
  summary: {
    kind: string;
    risk: string;
    executor: string | null;
    model: string | null;
    orders: number;
    first: number;
    accepted: number;
    unknown: number;
    retries: number;
    cost_usd: number;
    cost_per_accepted: number | null;
    sd_usd: number | null;
  }[];
  comparisons: { kind: string; executor: string; from: string; to: string }[];
}
export function ModelReport() {
  const { t, i18n } = useTranslation('models');
  const [project, setProject] = useState('');
  const [days, setDays] = useState('90');
  const [expanded, setExpanded] = useState(false);
  const projects = useQuery({ ...projectsQuery, enabled: expanded });
  const report = useQuery({
    queryKey: ['model-report', project, days],
    enabled: expanded && !!project,
    queryFn: () =>
      api<Report>('/models/report?project=' + encodeURIComponent(project) + '&days=' + days),
  });
  const money = new Intl.NumberFormat(i18n.language, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 6,
  });
  const price = (v: number | null) => (v === null ? '—' : money.format(v));
  const data = report.data;
  function download() {
    const href = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = href;
    a.download = 'runlane-models-' + project + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  return (
    <details
      className="mt-4 rounded-control border border-border p-3"
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">{t('report.title')}</summary>
      {expanded && (
        <div className="mt-3 grid gap-3 text-sm">
          <p>{t('report.help')}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label={t('report.project')}
              value={project}
              onChange={(e) => setProject(e.target.value)}
            >
              <option value="">{t('report.select')}</option>
              {projects.data?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Select
              label={t('report.window')}
              value={days}
              onChange={(e) => setDays(e.target.value)}
            >
              {['7', '30', '90', '365'].map((n) => (
                <option key={n} value={n}>
                  {t('report.days', { n })}
                </option>
              ))}
            </Select>
          </div>
          {(projects.error || report.error) && (
            <p role="alert">{errorText(t, projects.error ?? report.error)}</p>
          )}
          {report.isLoading && <p role="status">{t('report.loading')}</p>}
          {data &&
            (data.summary.length === 0 ? (
              <p>{t('report.empty')}</p>
            ) : (
              <>
                {data.summary.map((r, i) => (
                  <div className="grid gap-1 break-words rounded-control bg-surface-2 p-3" key={i}>
                    <strong>
                      {r.executor} · {r.model || t('report.unknown')} · {t('board:kind.' + r.kind)}{' '}
                      · {t('report.' + r.risk)}
                    </strong>
                    <p>{t('report.counts', { ...r })}</p>
                    <p>
                      {t('report.price', {
                        total: price(r.cost_usd),
                        unit: price(r.cost_per_accepted),
                        spread: price(r.sd_usd),
                        missing: r.unknown,
                      })}
                    </p>
                  </div>
                ))}
                {days === '90' &&
                  data.comparisons.map((c, i) => <p key={i}>{t('report.comparison', { ...c })}</p>)}
                <button type="button" className="btn" onClick={download}>
                  {t('report.download')}
                </button>
              </>
            ))}
        </div>
      )}
    </details>
  );
}
