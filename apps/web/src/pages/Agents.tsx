import { useNotice } from '../app/notice.ts';
import { Link, useLocation } from '@tanstack/react-router';
import { meQuery } from '../lib/auth.ts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Glyph } from '../components/Glyph.tsx';
import { Panel } from '../components/Panel.tsx';
import { Field } from '../components/Field.tsx';
import { modelsQuery } from '../components/models/api.ts';
import { type Entry, active, Jobs } from '../components/home/Overview.tsx';
import { runnersQuery, useLiveRuns, useAutomation } from '../runs/api.ts';
import { api, errorText } from '../lib/api.ts';
import automation, { useSave } from '../settings/automation.tsx';
import models from '../settings/models.tsx';
import connections from '../settings/connections.tsx';
import runners from '../settings/runners.tsx';
import { isWorking, runLook } from '../runs/format.ts';
import { isPractice } from '../lib/practice.ts';
function RunnerSetup() {
  const { t } = useTranslation('home');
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
  const ids = new Set([
    'codex-cli',
    'claude-code',
    'agent-sdk',
    ...Object.keys(config.data?.executors ?? {}),
    ...(hosts.data ?? []).flatMap((r) => r.capabilities.executors),
  ]);
  const failure = hosts.error ?? config.error;
  return (
    <div className="agent-history">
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
              open={titleKey === runners.titleKey ? true : undefined}
              className="min-w-0 self-start rounded-panel border border-border bg-surface p-4"
            >
              <summary className="cursor-pointer font-medium">{t(titleKey)}</summary>
              <div className="mt-4 flex flex-col gap-3">
                <Section />
              </div>
            </details>
          ))}
      </div>
    </div>
  );
}
/** Past runs of the projects the user may see; the server filters. */
function RunHistory() {
  const { t } = useTranslation('home');
  const [term, setTerm] = useState('');
  const history = useInfiniteQuery({
    queryKey: ['runs', 'history', term],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<{ runs: Entry[]; next_cursor: string | null }>(
        '/runs?limit=200&q=' +
          encodeURIComponent(term) +
          (pageParam ? '&cursor=' + encodeURIComponent(pageParam) : ''),
      ),
    getNextPageParam: (last) => last.next_cursor,
    select: (data) => data.pages.flatMap((page) => page.runs),
  });
  const current = useQuery(active);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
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
  const failure = current.error ?? history.error;
  return (
    <div className="agent-history">
      {failure && (
        <p role="alert" className="text-danger">
          {errorText(t, failure)}
        </p>
      )}
      <Panel className="space-y-4">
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
            <Link key={r.id} className="block p-3 text-sm hover:bg-surface-2" to={'/runs/' + r.id}>
              {r.card.ref} · {r.card.title} · {t('runs:status.' + runLook(r).name)}
            </Link>
          ))}
        </div>
        {history.hasNextPage && (
          <button
            type="button"
            className="mt-2 min-h-11 cursor-pointer rounded-control px-3 text-sm font-medium text-accent hover:bg-surface-2 disabled:opacity-50"
            disabled={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {t('common:limit.more')}
          </button>
        )}
        <p role="status" className="sr-only">
          {t('desk.loadedRuns', { count: history.data?.length ?? 0 })}
        </p>
        {!shown?.length && !history.error && (
          <p className="mt-3 text-sm text-muted">
            {t(history.isPending ? 'common:loading' : 'desk.noResults')}
          </p>
        )}
      </Panel>
    </div>
  );
}
function ActiveRuns({ owner }: { owner: boolean }) {
  const { t } = useTranslation('workspace');
  const hosts = useQuery({ ...runnersQuery, enabled: owner, refetchInterval: 15000 });
  const state = useAutomation(owner);
  const save = useSave();
  const notify = useNotice();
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
  const err = hosts.error ?? state.error ?? save.error;
  return (
    <div className={'grid' + (isPractice ? '' : ' mt-5')}>
      <section>
        <h2>
          {isPractice ? <Link to="/board">{t('home:desk.active')}</Link> : t('home:desk.active')}
        </h2>
        <Jobs showPause={false} />
      </section>
      {owner && (
        <section>
          <h2>
            {isPractice ? (
              'Runner'
            ) : (
              <Link to="/agents" hash="runners">
                Runner
              </Link>
            )}
          </h2>
          <div className="panel pad">
            {hosts.data?.map((r) => (
              <div key={r.id}>
                <div className="between">
                  <strong>{r.name}</strong>
                  <span className={'pill ' + (r.status === 'online' ? 'green' : 'amber')}>
                    <i />
                    {t('home:desk.' + r.status)}
                  </span>
                </div>
                <p>
                  {r.kind === 'embedded' &&
                  ['chatgpt', 'apiKey'].includes(login.data?.status ?? '') &&
                  claude.data?.status === 'connected'
                    ? t('signedIn')
                    : r.capabilities.executors
                        .map((id) =>
                          id === 'codex-cli'
                            ? 'Codex'
                            : t('card:agent.names.' + id, { defaultValue: id }),
                        )
                        .join(' · ')}
                </p>
              </div>
            ))}
            {!hosts.data?.length && (
              <Link className="btn" to="/agents" hash="runners">
                {t('setup')}
              </Link>
            )}
            <hr />
            <button
              className="btn"
              disabled={!state.data || save.isPending}
              onClick={() => {
                const paused = !state.data?.paused;
                save.mutate(
                  { paused },
                  { onSuccess: () => notify(t(paused ? 'queue.paused' : 'resumed')) },
                );
              }}
            >
              <Glyph name={state.data?.paused ? 'Play' : 'Pause'} size={16} />
              {t(state.data?.paused ? 'resume' : 'pause')}
            </button>
            <p>{t('continue')}</p>
            {err && <p role="alert">{errorText(t, err)}</p>}
          </div>
        </section>
      )}
    </div>
  );
}

const TABS = ['active', 'history', 'runners'] as const;

function Agents() {
  const { t } = useTranslation('workspace');
  const hash = useLocation({ select: (l) => l.hash });
  const owner = useQuery(meQuery).data?.role === 'owner';
  useLiveRuns();
  const tabs = TABS.filter((tab) => owner || tab !== 'runners');
  const tab = isPractice ? 'active' : (tabs.find((name) => name === hash) ?? 'active');
  return (
    <>
      <div className="pagetitle">
        <h1>{t('home:desk.agents')}</h1>
        <p>{t(owner ? 'agentIntro' : 'agentIntroMember')}</p>
      </div>
      {!isPractice && (
        <nav className="ws-tabs" aria-label={t('home:desk.agents')}>
          {tabs.map((name) => (
            <Link
              key={name}
              to="/agents"
              hash={name === 'active' ? '' : name}
              // The tabs differ in the hash only; the router marks the current one.
              activeOptions={{ includeHash: true, exact: true }}
              resetScroll={false}
            >
              {t('agentTabs.' + name)}
            </Link>
          ))}
        </nav>
      )}
      {tab === 'active' ? (
        <ActiveRuns owner={owner} />
      ) : (
        <div className="editor mt-5">{tab === 'history' ? <RunHistory /> : <RunnerSetup />}</div>
      )}
    </>
  );
}

export default Agents;
