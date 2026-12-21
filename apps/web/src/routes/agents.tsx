import { useLocation } from '@tanstack/react-router';
import { meQuery } from '../lib/auth.ts';
import { useQuery } from '@tanstack/react-query';
import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { Glyph } from '../components/Glyph.tsx';
import { Panel } from '../components/Panel.tsx';
import { Field } from '../components/Field.tsx';
import { modelsQuery } from '../components/models/api.ts';
import { type Entry, active, RunRow } from '../components/home/Overview.tsx';
import { runnersQuery, useLiveRuns } from '../runs/api.ts';
import { api, errorText } from '../lib/api.ts';
import automation from '../settings/automation.tsx';
import models from '../settings/models.tsx';
import connections from '../settings/connections.tsx';
import runners from '../settings/runners.tsx';
import { isWorking } from '../runs/format.ts';
function Agents() {
  const { t } = useTranslation('home');
  const setup = useLocation({ select: (l) => l.hash === 'runners' });
  const owner = useQuery(meQuery).data?.role === 'owner';
  const hosts = useQuery({ ...runnersQuery, refetchInterval: 15000 });
  const config = useQuery(modelsQuery);
  const login = useQuery({
    enabled: owner,
    queryKey: ['codex-login'],
    queryFn: () => api<{ status: string }>('/connections/codex-login'),
    retry: false,
    staleTime: 15000,
  });
  const claude = useQuery({
    enabled: owner,
    queryKey: ['claude-login'],
    queryFn: () => api<{ status: string }>('/connections/claude-login'),
    retry: false,
    staleTime: 15000,
  });
  const [term, setTerm] = useState('');
  const history = useQuery({
    queryKey: ['runs', 'history', term],
    queryFn: () =>
      api<{ runs: Entry[] }>('/runs?limit=500&q=' + encodeURIComponent(term)).then((r) => r.runs),
  });
  const current = useQuery(active);
  useLiveRuns();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const ids = new Set([
    'codex-cli',
    'claude-code',
    'agent-sdk',
    ...Object.keys(config.data?.executors ?? {}),
    ...(hosts.data ?? []).flatMap((r) => r.capabilities.executors),
  ]);
  useEffect(() => {
    const timer = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  const rows = history.data?.filter(
    (r) => filter === 'all' || (filter === 'queue' ? r.status === 'queued' : isWorking(r.status)),
  );
  const shown =
    filter !== 'all' && !term
      ? current.data?.filter((r) =>
          filter === 'queue' ? r.status === 'queued' : isWorking(r.status),
        )
      : rows;
  const failure = current.error ?? hosts.error ?? config.error ?? history.error;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t('desk.agents')}</h1>
      {failure && (
        <p role="alert" className="text-danger">
          {errorText(t, failure)}
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {[...ids].map((id) => {
          const machines = hosts.data?.filter((r) => r.capabilities.executors.includes(id)) ?? [];
          const list = config.data?.executors[id]?.models ?? [];
          return (
            <Panel key={id} className="ws-panel min-w-0 space-y-3 break-words text-sm">
              <h2 className="flex items-center gap-3 text-base font-semibold">
                <span className="ws-icon iris">
                  <Glyph name="Cpu" />
                </span>
                {t('card:agent.names.' + id, { defaultValue: id })}
              </h2>
              {!machines.length && (
                <p className="text-muted">
                  {t(hosts.isPending ? 'common:loading' : 'desk.unavailable')}
                </p>
              )}
              {machines.map((r) => (
                <div key={r.id}>
                  <p className="flex flex-wrap justify-between gap-2">
                    <strong>
                      {r.name} · {r.capabilities.os}
                    </strong>
                    <span className={r.status === 'online' ? 'ws-badge mint' : 'ws-badge'}>
                      {t('desk.' + r.status)}
                    </span>
                  </p>
                  <p className="text-muted">
                    {r.kind === 'embedded' && id === 'claude-code' && claude.data
                      ? t('desk.' + claude.data.status)
                      : id === 'codex-cli' && r.kind === 'embedded' && login.data
                        ? t('connections:login.' + login.data.status)
                        : t('desk.unknown')}
                  </p>
                </div>
              ))}
              {!!list.length && (
                <details>
                  <summary className="cursor-pointer text-accent">
                    {t('desk.models')} ({list.length})
                  </summary>
                  <ul className="mt-2 font-mono text-xs">
                    {list.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                </details>
              )}
            </Panel>
          );
        })}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {[automation, runners, models, connections]
          .filter((section) => !section.ownerOnly || owner)
          .map(({ titleKey, component: Section }) => (
            <details
              key={titleKey}
              id={titleKey === runners.titleKey ? 'runners' : undefined}
              open={setup && titleKey === runners.titleKey ? true : undefined}
              className="min-w-0 self-start rounded-panel border border-border bg-surface p-4"
            >
              <summary className="cursor-pointer font-medium">{t(titleKey)}</summary>
              <div className="mt-4 flex flex-col gap-3">
                <Section />
              </div>
            </details>
          ))}
      </div>
      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t('desk.recent')}</h2>
          <div className="ws-tabs">
            {['all', 'active', 'queue'].map((k) => (
              <button
                key={k}
                aria-pressed={filter === k}
                onClick={() => setFilter(k)}
                className="min-h-10 rounded-control px-3 text-sm aria-pressed:bg-surface-2"
              >
                {t('desk.' + k)}
              </button>
            ))}
          </div>
        </div>
        <Field
          type="search"
          label={t('desk.historySearch')}
          maxLength={200}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="mt-2 divide-y divide-border">
          {shown?.map((r) => (
            <RunRow key={r.id} run={r} />
          ))}
        </div>
        {!shown?.length && !history.error && (
          <p className="mt-3 text-sm text-muted">
            {t(history.isPending ? 'common:loading' : 'desk.noResults')}
          </p>
        )}
      </Panel>
    </div>
  );
}
export default defineRoute({
  path: '/agents',
  component: Agents,
  nav: { labelKey: 'home:desk.agents', order: 15 },
});
