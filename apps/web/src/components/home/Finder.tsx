import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useState, useEffect } from 'react';
import { projectsQuery } from '../../board/api.ts';
import { meQuery } from '../../lib/auth.ts';
import { api, errorText } from '../../lib/api.ts';
import type { ApiCard } from '../../board/types.ts';
import { Icon } from '../Icon.tsx';
import { Dialog } from '../Dialog.tsx';
import { Field } from '../Field.tsx';
function Finder({ close }: { close: () => void }) {
  const { t } = useTranslation('home');
  const me = useQuery(meQuery);
  const key = 'werkbank.favorites.' + me.data?.id;
  const [pins, setPins] = useState<string[]>(() => {
    try {
      return (localStorage.getItem(key) ?? '').split(',').filter(Boolean);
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
  const projects = useQuery(projectsQuery);
  const cards = useQuery({
    queryKey: ['projects', 'search', term],
    queryFn: () => api<{ cards: ApiCard[] }>('/cards?q=' + encodeURIComponent(term)),
    enabled: !!term,
  });
  const list = projects.data
    ?.filter((p) => (p.name + ' ' + p.slug).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)));
  const slugs = new Map(projects.data?.map((p) => [p.id, p.slug]));
  return (
    <Dialog title={t('desk.search')} onClose={close} side>
      <Field
        type="search"
        data-autofocus
        label={t('desk.search')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {(cards.error || projects.error) && (
        <p role="alert">{errorText(t, cards.error ?? projects.error)}</p>
      )}
      {term &&
        term === q.trim() &&
        cards.data?.cards
          .filter((c) => slugs.has(c.project_id))
          .map((c) => (
            <Link
              className="block rounded-control p-2 hover:bg-surface-2"
              key={c.id}
              onClick={close}
              to={'/projects/' + slugs.get(c.project_id) + '/' + c.ref}
            >
              <small className="text-muted">{c.ref}</small> {c.title}
            </Link>
          ))}
      {!list?.length && term && cards.data?.cards.length === 0 && <p>{t('desk.noResults')}</p>}
      {list?.map((p) => (
        <div key={p.id} className="flex items-center border-b border-border">
          <button
            aria-label={t('desk.pin') + ' ' + p.name}
            aria-pressed={pins.includes(p.id)}
            className="size-11 shrink-0 text-xl text-muted aria-pressed:text-accent"
            onClick={() => {
              const next = pins.includes(p.id) ? pins.filter((id) => id !== p.id) : [p.id, ...pins];
              setPins(next);
              try {
                localStorage.setItem(key, next.join(','));
              } catch {
                /* private mode */
              }
            }}
          >
            {pins.includes(p.id) ? '★' : '☆'}
          </button>
          <Link
            className="min-w-0 flex-1 truncate py-3 hover:underline"
            to={'/projects/' + p.slug}
            onClick={close}
          >
            {p.name}
          </Link>
        </div>
      ))}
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
      <button
        className="ml-auto flex min-h-11 items-center gap-2 rounded-control px-2 hover:bg-surface-2"
        aria-label={t('desk.search')}
        onClick={() => setOpen(true)}
      >
        <Icon name="search" />
        <span className="hidden sm:inline">{t('workspace:search')}</span>
        <kbd className="hidden text-xs text-muted xl:block">{t('interface:searchShortcut')}</kbd>
      </button>
      {open && <Finder close={() => setOpen(false)} />}
    </>
  );
}
