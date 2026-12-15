import { Language } from '../components/Language.tsx';
import { SearchButton } from '../components/home/Finder.tsx';
import { useState } from 'react';
import { Icon } from '../components/Icon.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { meQuery } from '../lib/auth.ts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, Outlet, useMatches } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button.tsx';
import { api } from '../lib/api.ts';
import { navEntries } from './pages.ts';

export function Layout() {
  const { t } = useTranslation();
  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    // A full page load drops all cached data of the session.
    onSuccess: () => location.assign('/login'),
  });

  const wide = useMatches({ select: (matches) => matches.some((m) => m.staticData.wide) });

  const inProject = useMatches({
    select: (matches) => matches.some((m) => m.pathname.startsWith('/projects/')),
  });
  const [menu, setMenu] = useState(false);
  const user = useQuery(meQuery).data;
  const initials = user?.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
  const links = (
    <>
      <nav aria-label={t('nav.label')} className="flex min-w-0 flex-col gap-1 lg:flex-row">
        {navEntries
          .filter(
            (entry) =>
              user?.role === 'owner' || !['/agents', '/import', '/system'].includes(entry.path),
          )
          .map((entry) => (
            <Link
              key={entry.path}
              to={entry.path}
              onClick={() => setMenu(false)}
              className={`flex min-h-11 items-center rounded-control px-2 hover:bg-surface-2 sm:px-3 ${entry.path === '/' && inProject ? 'font-semibold shadow-[inset_0_-3px_var(--brand)]' : ''}`}
              activeProps={{
                className: 'bg-surface-2 font-semibold shadow-[inset_0_-3px_var(--brand)]',
              }}
              activeOptions={{ exact: entry.path === '/' }}
            >
              {t(entry.labelKey)}
            </Link>
          ))}
      </nav>
      <Button variant="ghost" className="lg:order-1" onClick={() => logout.mutate()}>
        {t('nav.logout')}
      </Button>
      <Language />
    </>
  );
  return (
    <div className={`flex flex-col ${wide ? 'h-dvh' : 'min-h-dvh'}`}>
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-1.5 lg:px-6 lg:py-2.5 text-sm">
        <Link to="/" className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <img src="/icon.svg" alt="" className="size-8 rounded-control" />
          {t('appName')}
        </Link>
        <div className="hidden lg:contents">{links}</div>
        <SearchButton />
        {initials && (
          <span
            title={user?.name}
            className="lg:order-2 grid size-9 place-items-center rounded-full bg-surface-2 text-xs font-semibold lg:ml-0"
          >
            {initials}
          </span>
        )}
        <button
          className="grid size-11 place-items-center text-xl lg:hidden"
          aria-label={t('nav.label')}
          aria-expanded={menu}
          onClick={() => setMenu(true)}
        >
          <Icon name="menu" />
        </button>
        {menu && (
          <Dialog title={t('nav.label')} onClose={() => setMenu(false)}>
            {links}
          </Dialog>
        )}
      </header>
      <main
        className={
          wide ? 'flex min-h-0 flex-1 flex-col' : 'mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6'
        }
      >
        <Outlet />
      </main>
    </div>
  );
}
