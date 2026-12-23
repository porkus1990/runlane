import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useState, useEffect } from 'react';
import { navigation } from '../../app/pages.ts';
import { projectsQuery } from '../../board/api.ts';
import { meQuery } from '../../lib/auth.ts';
import { getWithLegacy } from '../../lib/legacy-storage.ts';
import { api, errorText } from '../../lib/api.ts';
import type { ApiCard } from '../../board/types.ts';
import { Glyph } from '../Glyph.tsx';
import { Dialog } from '../Dialog.tsx';
import { workspaceQuery } from '../../board/workspace.ts';
import { isPractice } from '../../lib/practice.ts';
let practicePins: string[] = [];
function Finder({ close }: { close: () => void }) {
  const { t } = useTranslation('home');
  const me = useQuery(meQuery);
  const key = 'runlane.favorites.' + me.data?.id;
  const legacyKey = 'werkbank.favorites.' + me.data?.id;
  const [pins, setPins] = useState<string[]>(() => {
    try {
      if (isPractice) return practicePins;
      return (getWithLegacy(localStorage, key, legacyKey) ?? '').split(',').filter(Boolean);
    } catch {
      return [];
    }
  });
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setTerm(q.trim()), 200);
    return () => clearTimeout(id);
  }, [q]);
  const items = useQuery(workspaceQuery);
  const projects = useQuery(projectsQuery);
  const cards = useQuery({
    queryKey: ['projects', 'search', term],
    queryFn: () => api<{ cards: ApiCard[] }>('/cards?q=' + encodeURIComponent(term)),
    enabled: !!term,
  });
  const list = projects.data
    ?.filter((p) => (p.name + ' ' + p.slug).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)));
  const destinations = navigation(me.data?.role === 'owner')
    .filter((entry) => entry.order < 20 || (q.trim() && !isPractice))
    .map(({ path, labelKey }) => ({
      path,
      label: t(path === '/' ? 'desk.title' : labelKey),
    }))
    .filter(({ label }) => label.toLowerCase().includes(q.trim().toLowerCase()));
  const slugs = new Map(projects.data?.map((p) => [p.id, p.slug]));
  return (
    <Dialog workspace title={t('workspace:search')} onClose={close}>
      <input
        id="q"
        role="searchbox"
        data-autofocus
        aria-label={t('desk.search')}
        placeholder={t('workspace:searchHint')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div id="results">
        {(cards.error || projects.error) && (
          <p role="alert">{errorText(t, cards.error ?? projects.error)}</p>
        )}
        {(q.trim() ? (term === q.trim() ? cards.data?.cards : []) : items.data?.cards)
          ?.filter((c) => slugs.has(c.project_id))
          .map((c) => (
            <Link
              className="nav"
              key={c.id}
              to={'/tasks/' + slugs.get(c.project_id) + '/' + c.ref}
              onClick={close}
            >
              {c.title + ' · ' + c.ref}
            </Link>
          ))}
        {destinations.map(({ path, label }) => (
          <Link key={path} to={path} className="nav" onClick={close}>
            {label}
          </Link>
        ))}
        {list?.map((p) => (
          <div key={p.id} className="pin-row">
            <Link className="nav" to="/board" search={{ project: p.slug }} onClick={close}>
              {p.name}
            </Link>
            <button
              aria-label={t('desk.pin') + ' ' + p.name}
              aria-pressed={pins.includes(p.id)}
              onClick={() => {
                const next = pins.includes(p.id)
                  ? pins.filter((id) => id !== p.id)
                  : [p.id, ...pins];
                setPins(next);
                try {
                  if (isPractice) practicePins = next;
                  else localStorage.setItem(key, next.join(','));
                } catch {
                  /* private mode */
                }
              }}
            >
              ★
            </button>
          </div>
        ))}
        {!destinations.length &&
          !list?.length &&
          term === q.trim() &&
          term &&
          cards.data?.cards.length === 0 && <p>{t('desk.noResults')}</p>}
      </div>
    </Dialog>
  );
}
export function SearchButton() {
  const { t } = useTranslation('home');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'k' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <>
      <button className="search" aria-label={t('desk.search')} onClick={() => setOpen(true)}>
        <Glyph name="Search" size={17} />
        <span>{t('workspace:search')}</span>
        <kbd>{t('interface:searchShortcut')}</kbd>
      </button>
      {open && <Finder close={() => setOpen(false)} />}
    </>
  );
}
