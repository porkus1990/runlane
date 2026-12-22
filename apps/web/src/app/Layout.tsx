import { useState, useEffect } from 'react';
import { Notice } from './notice.ts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, Outlet, useMatches, useLocation, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Language } from '../components/Language.tsx';
import { SearchButton } from '../components/home/Finder.tsx';
import { NewTask } from '../components/home/NewTask.tsx';
import { NewProjectDialog } from '../components/home/NewProjectDialog.tsx';
import { Glyph, ProjectGlyph } from '../components/Glyph.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { meQuery } from '../lib/auth.ts';
import { api } from '../lib/api.ts';
import { projectsQuery } from '../board/api.ts';
import { isPractice } from '../lib/practice.ts';
import { countQuery, overviewQuery } from '../board/workspace.ts';
import { useLiveBoard } from '../board/live.ts';
import { navEntries } from './pages.ts';

const symbols: Record<string, string> = {
  '/': 'LayoutDashboard',
  '/inbox': 'Inbox',
  '/board': 'Columns3',
  '/agents': 'Cpu',
  '/integrations': 'Blocks',
  '/approvals': 'ShieldCheck',
  '/import': 'FolderOpen',
  '/settings': 'Settings',
  '/help': 'CircleHelp',
};
export function Layout() {
  const { t } = useTranslation();
  useEffect(() => {
    if (isPractice) document.title = 'Runlane · ' + t('demo:simulation');
  }, [t]);
  const user = useQuery(meQuery).data;
  const owner = user?.role === 'owner';
  const projectList = useQuery(projectsQuery);
  const projects = projectList.data ?? [];
  const locationInfo = useLocation();
  const path = locationInfo.pathname;
  const summary = useQuery({
    ...overviewQuery,
    enabled: path === '/',
    select: (data) => data.count,
    refetchInterval: (query) => (query.state.data?.queued ? 15000 : false),
  });
  const counts = useQuery({
    ...countQuery,
    enabled: path !== '/',
    refetchInterval: (query) => (query.state.data?.queued ? 15000 : false),
  });
  const count = path === '/' ? summary.data : counts.data?.count;
  const navigate = useNavigate();
  useLiveBoard();
  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => location.assign('/login'),
  });
  const wide = useMatches({ select: (matches) => matches.some((m) => m.staticData.wide) });
  const detail = path.startsWith('/tasks/');
  const source = detail ? (locationInfo.state.fromWorkspace ?? '/') : path;
  const selected = String(locationInfo.search['project'] ?? '');
  const project = projects.find((p) =>
    path === '/board' ? p.slug === selected : path.split('/')[2] === p.slug,
  );
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(''), 2800);
    return () => clearTimeout(timeout);
  }, [notice]);
  const [practiceSettings, setPracticeSettings] = useState(false);
  const [menu, setMenu] = useState(false);
  const [account, setAccount] = useState(false);
  const [compact, setCompact] = useState(false);
  const [task, setTask] = useState(false);
  const [create, setCreate] = useState(false);
  const pages = navEntries
    .map((e) => ({ ...e, path: e.path.split('/{')[0]! }))
    .filter((e) => owner || !['/agents', '/import', '/integrations'].includes(e.path));
  const primary = pages.filter((e) => e.order < 20);
  const here = pages.find((e) => e.path === source || source.startsWith(e.path + '/'));
  const label = (e: (typeof pages)[number]) => t(e.path === '/' ? 'home:desk.title' : e.labelKey);
  const close = () => {
    setMenu(false);
    setAccount(false);
    setPracticeSettings(false);
  };
  const brand = (cls = '') => (
    <Link className={cls} to="/">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
        <rect width="512" height="512" fill="#161514" />
        <g fill="#f2a53c">
          <rect x="108" y="128" width="80" height="256" rx="16" />
          <rect x="216" y="128" width="80" height="176" rx="16" />
          <rect x="324" y="128" width="80" height="112" rx="16" />
        </g>
      </svg>
      <strong>{t('appName')}</strong>
    </Link>
  );
  const nav = (mobile = false) => (
    <>
      <div className="sidebody">
        <nav aria-label={t('nav.label')}>
          {primary.map((e) => (
            <Link
              key={e.path}
              to={e.path}
              title={label(e)}
              aria-label={mobile && e.path === '/' ? t('home:nav') : label(e)}
              className={'nav ' + (here === e && !(e.path === '/board' && selected) ? 'on' : '')}
              onClick={close}
            >
              <Glyph name={symbols[e.path]!} />
              <span>{label(e)}</span>
              {e.path === '/inbox' && !!count && <b className="num">{count}</b>}
            </Link>
          ))}
        </nav>
        <div className="sep" />
        <small>
          {owner ? (
            <button
              onClick={() => {
                close();
                setCreate(true);
              }}
              title={t('home:new.button')}
              aria-label={t('home:new.button')}
              style={{ textTransform: 'inherit' }}
            >
              {t('home:title')}
            </button>
          ) : (
            t('home:title')
          )}
        </small>
        {projects.map((p, i) => (
          <Link
            key={p.id}
            title={p.name}
            aria-label={p.name}
            className={'nav ' + (!detail && project?.id === p.id ? 'on' : '')}
            to="/board"
            search={{ project: p.slug }}
            onClick={close}
          >
            <ProjectGlyph index={i} small />
            <span>{p.name}</span>
          </Link>
        ))}
      </div>
      <div className="foot">
        <button
          className="nav"
          title={t('workspace:resetDemo')}
          onClick={() => {
            close();
            if (isPractice) location.assign('/practice/');
            else if (path === '/demo') location.reload();
            else void navigate({ to: '/demo' });
          }}
        >
          <Glyph name="RotateCcw" size={16} />
          <span>{t('workspace:resetDemo')}</span>
        </button>
        {isPractice ? (
          <button
            className="nav"
            title={t('settings:nav')}
            onClick={() => {
              close();
              setPracticeSettings(true);
            }}
          >
            <Glyph name="Settings" />
            <span>{t('settings:nav')}</span>
          </button>
        ) : (
          <Link
            to="/settings"
            className={'nav ' + (path === '/settings' ? 'on' : '')}
            onClick={close}
            title={t('settings:nav')}
          >
            <Glyph name="Settings" />
            <span>{t('settings:nav')}</span>
          </Link>
        )}
        <div className="sep" />
        <button
          className="account"
          title={t('workspace:mine')}
          onClick={() => {
            setMenu(false);
            setAccount(true);
          }}
        >
          <b>
            {user?.name
              .trim()
              .split(/\s+/)
              .slice(0, 2)
              .map((s) => s[0])
              .join('')
              .toUpperCase()}
          </b>
          <div>
            {user?.name}
            <em>{t('workspace:mine')}</em>
          </div>
        </button>
      </div>
    </>
  );
  return (
    <div className={'rl ' + (compact ? 'slim' : '')}>
      <aside>
        <div className="wordmark">
          {brand()}
          <button
            className="quiet"
            onClick={() => setCompact(!compact)}
            aria-label={t('workspace:sidebar')}
            aria-expanded={!compact}
          >
            <Glyph name="PanelLeft" size={17} />
          </button>
        </div>
        {nav()}
      </aside>
      <section className={'layout ' + (wide ? 'is-wide' : '')}>
        <header>
          <button
            className="mob"
            aria-label={t('nav.label')}
            aria-expanded={menu}
            onClick={() => setMenu(true)}
          >
            <Glyph name="Menu" size={22} />
          </button>
          <div className="crumb">
            <Glyph name={symbols[here?.path ?? ''] ?? 'Layers'} size={17} />
            {here ? <Link to={here.path}>{label(here)}</Link> : (project?.name ?? t('appName'))}
            {(detail || (path === '/board' && project)) && (
              <>
                <Glyph name="ChevronRight" size={14} />
                {detail
                  ? path.split('/').at(-1)
                  : project && <Link to={'/projects/' + project.slug}>{project.name}</Link>}
              </>
            )}
          </div>
          {brand('mob mbrand')}
          <div className="tools">
            <SearchButton />
            {owner && (
              <button
                aria-label={t('home:desk.task')}
                disabled={!projectList.data}
                onClick={() => (projects.length ? setTask(true) : setCreate(true))}
                className="btn primary"
              >
                <Glyph name="Plus" />
                <span>{t('home:desk.task').replace(/^\+\s*/, '')}</span>
              </button>
            )}
          </div>
        </header>
        <main className={detail || primary.some((e) => e.path === path) ? '' : 'editor'}>
          <Notice.Provider value={setNotice}>
            <Outlet />
          </Notice.Provider>
        </main>
        <nav className="dock" aria-label={t('workspace:shortcuts')}>
          {primary.map((e) => (
            <Link key={e.path} to={e.path} className={here === e ? 'current' : ''}>
              <Glyph name={symbols[e.path]!} size={21} />
              {e.path === '/integrations'
                ? t('workspace:services')
                : e.path === '/inbox'
                  ? t('workspace:inbox')
                  : label(e)}
            </Link>
          ))}
        </nav>
      </section>
      <div id="toast" className={notice ? 'show' : ''} aria-live="polite" aria-atomic="true">
        {notice}
      </div>
      {menu && (
        <Dialog title={t('appName')} accessibleTitle={t('nav.label')} onClose={close} workspace>
          {nav(true)}
        </Dialog>
      )}
      {practiceSettings && (
        <Dialog title={t('settings:nav')} onClose={close} workspace>
          <p>{t('demo:practice.local')}</p>
          <button
            className="btn"
            onClick={() => {
              close();
              void navigate({ to: '/integrations' });
            }}
          >
            <Glyph name="Blocks" size={16} />
            {t('workspace:integrations')}
          </button>
          <button
            className="btn"
            onClick={() => {
              close();
              void navigate({ to: '/agents' });
            }}
          >
            <Glyph name="Cpu" size={16} />
            {t('demo:practice.limits')}
          </button>
          <button className="btn" onClick={() => location.assign('/practice/')}>
            <Glyph name="RotateCcw" size={16} />
            {t('workspace:resetDemo')}
          </button>
        </Dialog>
      )}
      {account && isPractice && (
        <Dialog title={t('demo:simulation')} onClose={close} workspace>
          <p>{t('demo:practice.local')}</p>
          <a className="btn primary" href="/">
            {t('demo:practice.exit')}
          </a>
        </Dialog>
      )}
      {account && !isPractice && (
        <Dialog title={t('workspace:mine')} onClose={close} workspace>
          <a className="nav" href="/practice/">
            <Glyph name="Play" />
            {t('demo:practice.enter')}
          </a>
          {pages
            .filter((p) => p.order >= 20)
            .map((p) => (
              <Link key={p.path} to={p.path} onClick={close} className="nav">
                <Glyph name={symbols[p.path] ?? 'Layers'} />
                {label(p)}
              </Link>
            ))}
          {owner && (
            <button
              className="nav"
              onClick={() => {
                close();
                setCreate(true);
              }}
            >
              <Glyph name="Plus" />
              {t('home:new.button')}
            </button>
          )}
          {owner && (
            <Link className="nav" to="/agents" hash="history" onClick={close}>
              <Glyph name="History" />
              {t('home:desk.history')}
            </Link>
          )}
          <div className="between editor">
            <Language />
            <button onClick={() => logout.mutate()}>{t('nav.logout')}</button>
          </div>
        </Dialog>
      )}
      {create && <NewProjectDialog onClose={() => setCreate(false)} />}
      {task && (
        <Notice.Provider value={setNotice}>
          <NewTask projects={projects} initial={project?.slug} close={() => setTask(false)} />
        </Notice.Provider>
      )}
    </div>
  );
}
