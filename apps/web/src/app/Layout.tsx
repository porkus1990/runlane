import { useState, useEffect } from 'react';
import { Notice } from './notice.ts';
import { Toast, useToast } from '../components/Toast.tsx';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, Outlet, useMatches, useLocation } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Theme } from '../components/Theme.tsx';
import { Language } from '../components/Language.tsx';
import { SearchButton } from '../components/home/Finder.tsx';
import { NewTask } from '../components/home/NewTask.tsx';
import { NewProjectDialog } from '../components/home/NewProjectDialog.tsx';
import { SettingsShortcuts } from '../components/home/SettingsShortcuts.tsx';
import { Glyph, initials, ProjectGlyph } from '../components/Glyph.tsx';
import { ConfirmationProvider } from '../components/Confirmation.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { meQuery } from '../lib/auth.ts';
import { api } from '../lib/api.ts';
import { clearDrafts } from '../lib/draft-store.ts';
import { projectsQuery } from '../board/api.ts';
import { isPractice } from '../lib/practice.ts';
import { inboxCountQuery, inboxQuery } from '../components/home/inbox.ts';
import { useLiveBoard } from '../board/live.ts';
import { navigation } from './pages.ts';
import { AccessRevokedNotice } from '../components/AccessRevokedNotice.tsx';
import { ConnectionBanner } from '../components/ConnectionBanner.tsx';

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
  '/system': 'Activity',
  '/welcome': 'Compass',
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
    ...inboxQuery,
    enabled: path === '/',
    select: (data) => data.count,
    refetchInterval: (query) => (query.state.data?.queued ? 15000 : false),
  });
  const counts = useQuery({
    ...inboxCountQuery,
    enabled: path !== '/',
    refetchInterval: (query) => (query.state.data?.queued ? 15000 : false),
  });
  const count = path === '/' ? summary.data : counts.data?.count;
  useLiveBoard();
  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      clearDrafts();
      location.assign('/login');
    },
  });
  const wide = useMatches({ select: (matches) => matches.some((m) => m.staticData.wide) });
  const detail = path.startsWith('/tasks/');
  const source = detail ? (locationInfo.state.fromWorkspace ?? '/') : path;
  const selected = String(locationInfo.search['project'] ?? '');
  const project = projects.find((p) =>
    path === '/board' ? p.slug === selected : path.split('/')[2] === p.slug,
  );
  // Members with the right to edit somewhere may add tasks there; missing rights mean no.
  const editable = owner ? projects : projects.filter((p) => p.permissions?.edit === true);
  const toast = useToast();
  const [settings, setSettings] = useState(false);
  const [menu, setMenu] = useState(false);
  const [account, setAccount] = useState(false);
  const [compact, setCompact] = useState(false);
  const [task, setTask] = useState(false);
  const [create, setCreate] = useState(false);
  const pages = navigation(owner);
  const primary = pages.filter((e) => e.order < 20);
  const here = pages.find((e) => e.path === source || source.startsWith(e.path + '/'));
  const label = (e: (typeof pages)[number]) => t(e.path === '/' ? 'home:desk.title' : e.labelKey);
  const close = () => {
    setMenu(false);
    setAccount(false);
    setSettings(false);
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
            // The practice workspace has no project pages of its own.
            {...(isPractice
              ? { to: '/board', search: { project: p.slug } }
              : { to: '/projects/' + p.slug })}
            onClick={close}
          >
            <ProjectGlyph index={i} small />
            <span>{p.name}</span>
          </Link>
        ))}
      </div>
      <div className="foot">
        {/* Only where there is something to reset: in the demo and the practice workspace. */}
        {(isPractice || path === '/demo') && (
          <button
            className="nav"
            title={t('workspace:resetDemo')}
            onClick={() => {
              close();
              if (isPractice) location.assign('/practice/');
              else location.reload();
            }}
          >
            <Glyph name="RotateCcw" size={16} />
            <span>{t('workspace:resetDemo')}</span>
          </button>
        )}
        <button
          className={'nav ' + (path === '/settings' ? 'on' : '')}
          title={t('settings:nav')}
          aria-haspopup="dialog"
          onClick={() => {
            setMenu(false);
            setSettings(true);
          }}
        >
          <Glyph name="Settings" />
          <span>{t('settings:nav')}</span>
        </button>
        <div className="sep" />
        <button
          className="account"
          title={t('workspace:mine')}
          onClick={() => {
            setMenu(false);
            setAccount(true);
          }}
        >
          <b>{user && initials(user.name)}</b>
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
      <ConfirmationProvider>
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
              {(owner || editable.length > 0) && (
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
          <ConnectionBanner />
          <AccessRevokedNotice />
          <main className={detail || primary.some((e) => e.path === path) ? '' : 'editor'}>
            <Notice.Provider value={toast.show}>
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
        <Toast toast={toast} />
        {menu && (
          <Dialog title={t('appName')} accessibleTitle={t('nav.label')} onClose={close} workspace>
            {nav(true)}
          </Dialog>
        )}
        {settings && <SettingsShortcuts owner={owner} onClose={close} />}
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
            {project && (
              <Link className="nav" to={'/projects/' + project.slug} onClick={close}>
                <Glyph name="Kanban" />
                {t('planning:board')} · {project.name}
              </Link>
            )}
            <Link className="nav" to="/demo" onClick={close}>
              <Glyph name="Columns3" />
              {t('workspace:openDemo')}
            </Link>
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
            <div className="account-controls editor">
              <Language />
              <Theme />
              <button className="btn" onClick={() => logout.mutate()}>
                {t('nav.logout')}
              </button>
            </div>
          </Dialog>
        )}
        {create && <NewProjectDialog onClose={() => setCreate(false)} />}
        {task && (
          <Notice.Provider value={toast.show}>
            <NewTask projects={editable} initial={project?.slug} close={() => setTask(false)} />
          </Notice.Provider>
        )}
      </ConfirmationProvider>
    </div>
  );
}
