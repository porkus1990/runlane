import { useEffect, useState } from 'react';
import { meQuery } from '../lib/auth.ts';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { SettingsSection } from '../app/section.ts';
import { Panel } from './Panel.tsx';
import { Button } from './Button.tsx';

const groups = {
  people: ['account', 'team'],
  projects: ['new-project', 'schedule', 'cockpit-import', 'automation'],
  agents: ['models', 'runners', 'cloud'],
  services: ['connections', 'google', 'plugins', 'automation-links', 'flows'],
  operations: ['notifications', 'audit-log', 'system', 'billing', 'observability'],
};
const sections = Object.entries(
  import.meta.glob<SettingsSection>(['../settings/*.tsx', '!../settings/*.test.tsx'], {
    eager: true,
    import: 'default',
  }),
)
  .sort(([, a], [, b]) => a.order - b.order)
  .map(([file, section]) => {
    const id = file.split('/').pop()!.replace('.tsx', '');
    const group = Object.entries(groups).find(([, ids]) => ids.includes(id))?.[0] ?? 'services';
    return { id, group, ...section };
  });

const norm = (value: string) => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
export default function SettingsPage() {
  const { t } = useTranslation('settings');
  const owner = useQuery(meQuery).data?.role === 'owner';
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const target = location.hash.slice(1);
    if (!owner || !target.startsWith('settings-')) return;
    const frame = requestAnimationFrame(() =>
      document.getElementById(target)?.scrollIntoView({ block: 'start' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [owner]);
  const words = norm(search.trim()).split(/\s+/);
  const items = sections
    .filter(({ id }) => owner || id === 'account')
    .map((section) => {
      const { id, group, titleKey } = section;
      const label = t(titleKey);
      const text = norm(
        [label, id, t('categories.' + group), t('keywords.' + id, { defaultValue: '' })].join(' '),
      );
      return {
        ...section,
        label,
        visible:
          !owner ||
          ((category === 'all' || category === group) &&
            words.every((word) => text.includes(word))),
      };
    });
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      {owner && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <input
              type="search"
              className="min-h-11 min-w-0 flex-1 rounded-control border border-border bg-surface px-3"
              aria-label={t('search')}
              placeholder={t('search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {(category !== 'all' || search) && (
              <Button
                variant="secondary"
                onClick={() => {
                  setCategory('all');
                  setSearch('');
                }}
              >
                {t('clear')}
              </Button>
            )}
          </div>
          <div role="group" aria-label={t('category')} className="flex flex-wrap gap-2">
            {['all', ...Object.keys(groups)].map((key) => (
              <Button
                key={key}
                variant={category === key ? 'primary' : 'secondary'}
                aria-pressed={category === key}
                onClick={() => setCategory(key)}
              >
                {t('categories.' + key)}
              </Button>
            ))}
          </div>
          {!items.some((s) => s.visible) && <p role="status">{t('noResults')}</p>}
        </div>
      )}
      {items.map(({ id, visible, label, component: Section }) => (
        <div key={id} id={'settings-' + id} hidden={!visible}>
          <Panel className="flex flex-col gap-3">
            <h2 className="font-medium">{label}</h2>
            <Section />
          </Panel>
        </div>
      ))}
    </div>
  );
}
