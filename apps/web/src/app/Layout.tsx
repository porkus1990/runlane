import { useState, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useMatches, useLocation } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Language } from '../components/Language.tsx';
import { SearchButton } from '../components/home/Finder.tsx';
import { NewTask } from '../components/home/NewTask.tsx';
import { Glyph, ProjectGlyph } from '../components/Glyph.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { meQuery } from '../lib/auth.ts';
import { api } from '../lib/api.ts';
import { useServerEvent } from '../lib/events.ts';
import { projectsQuery } from '../board/api.ts';
import { attention, workspaceQuery } from '../board/workspace.ts';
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
  const user = useQuery(meQuery).data;
  const owner = user?.role === 'owner';
  const projects = useQuery(projectsQuery).data ?? [];
  const workspace = useQuery(workspaceQuery);
  const count = workspace.data?.cards.filter(attention).length;
  const client = useQueryClient();
  useLiveBoard();
  useServerEvent('run', () => void client.invalidateQueries({ queryKey: workspaceQuery.queryKey }));
  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => location.assign('/login'),
  });
  const wide = useMatches({ select: (matches) => matches.some((m) => m.staticData.wide) });
  const path = useLocation({ select: (l) => l.pathname });
  const selected = useLocation({ select: (l) => String(l.search['project'] ?? '') });
  const project = projects.find((p) =>
    path === '/board'
      ? p.slug === selected
      : path.startsWith('/projects/') && path.split('/')[2] === p.slug,
  );
  const [menu, setMenu] = useState(false);
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 1001px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1001px)');
    const resize = () => {
      setDesktop(media.matches);
      setMenu(false);
    };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  const [compact, setCompact] = useState(false);
  const [task, setTask] = useState(false);
  const pages = navEntries
    .map((e) => ({ ...e, path: e.path.split('/{')[0]! }))
    .filter((e) => owner || !['/agents', '/import', '/integrations'].includes(e.path));
  const here = pages.find((e) => e.path === path || path.startsWith(e.path + '/'));
  const close = () => setMenu(false);
  const brand = (
    <Link to="/" className="ws-logo">
      <img src="/icon.svg" alt="" className="size-8 rounded-control" />
      <strong>{t('appName')}</strong>
    </Link>
  );
  const navigation = (mobile: boolean) => (
    <>
      <nav aria-label={t('nav.label')}>
        {pages.map((e) => {
          const label = t(e.path === '/' && !mobile ? 'home:desk.title' : e.labelKey);
          return (
            <Link
              key={e.path}
              to={e.path}
              title={label}
              aria-label={label}
              activeOptions={{ exact: e.path === '/' }}
              className="ws-nav"
              onClick={close}
            >
              <Glyph name={symbols[e.path] ?? 'Layers'} />
              <span>{label}</span>
              {e.path === '/inbox' && !!count && <b className="ws-count">{count}</b>}
            </Link>
          );
        })}
      </nav>
      {!!projects.length && (
        <div className="ws-projects">
          <p>{t('home:title')}</p>
          {projects.map((p) => (
            <Link
              className="ws-nav"
              key={p.id}
              title={p.name}
              aria-label={p.name}
              to={'/projects/' + p.slug}
              onClick={close}
            >
              <ProjectGlyph slug={p.slug} />
              <span className="truncate">{p.name}</span>
            </Link>
          ))}
        </div>
      )}
      <div className="ws-account">
        <div className="flex items-center gap-2">
          <b>{user?.name.slice(0, 1).toUpperCase()}</b>
          <span className="truncate">{user?.name}</span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <Language />
          <button
            onClick={() => logout.mutate()}
            className="min-h-11 cursor-pointer text-xs text-muted"
          >
            {t('nav.logout')}
          </button>
        </div>
      </div>
    </>
  );
  return (
    <div className={'ws-shell ' + (compact ? 'ws-compact ' : '') + (wide ? 'ws-wide' : '')}>
      {desktop && (
        <aside className="ws-aside">
          <div className="ws-brand">
            {brand}
            <button
              onClick={() => setCompact(!compact)}
              aria-label={t('workspace:sidebar')}
              aria-expanded={!compact}
            >
              <Glyph name="PanelLeft" />
            </button>
          </div>
          {navigation(false)}
        </aside>
      )}
      <div className="ws-body">
        <header className="ws-top">
          <button
            className="ws-mobile size-11"
            aria-label={t('nav.label')}
            aria-expanded={menu}
            onClick={() => setMenu(true)}
          >
            <Glyph name="Menu" size={22} />
          </button>
          {brand}
          <div className="ws-crumb min-w-0">
            <Glyph name={symbols[here?.path ?? ''] ?? 'Layers'} />
            <span className="truncate">
              {here
                ? t(here.path === '/' ? 'home:desk.title' : here.labelKey)
                : (project?.name ?? t('appName'))}
            </span>
          </div>
          <SearchButton />
          {owner && !!projects.length && (
            <button
              aria-label={t('home:desk.task')}
              onClick={() => setTask(true)}
              className="ws-action brand"
            >
              <Glyph name="Plus" />
              <span>{t('home:desk.task').replace(/^\+\s*/, '')}</span>
            </button>
          )}
        </header>
        <main className={wide ? 'flex min-h-0 flex-1 flex-col' : 'ws-main'}>
          <Outlet />
        </main>
        <nav className="ws-dock" aria-label={t('workspace:shortcuts')}>
          {pages
            .filter((e) => e.order < 20)
            .map((e) => (
              <Link key={e.path} to={e.path} activeOptions={{ exact: true }}>
                <Glyph name={symbols[e.path]!} size={20} />
                {t(
                  e.path === '/'
                    ? 'home:desk.title'
                    : e.path === '/integrations'
                      ? 'workspace:services'
                      : e.path === '/inbox'
                        ? 'workspace:inbox'
                        : e.labelKey,
                )}
              </Link>
            ))}
        </nav>
      </div>
      {menu && (
        <Dialog title={t('nav.label')} onClose={close}>
          {navigation(true)}
        </Dialog>
      )}
      {task && <NewTask projects={projects} initial={project?.slug} close={() => setTask(false)} />}
    </div>
  );
}
