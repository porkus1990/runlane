import { useEffect, useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import { meQuery } from '../lib/auth.ts';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { SettingsSection } from '../app/section.ts';
import { Panel } from './Panel.tsx';
import { Glyph } from './Glyph.tsx';
import '../styles/settings.css';

const groups = {
  people: ['account', 'appearance', 'team'],
  projects: ['new-project', 'schedule', 'cockpit-import', 'automation'],
  agents: ['models', 'runners', 'cloud'],
  services: [
    'connections',
    'google',
    'plugins',
    'automation-links',
    'flows',
    'sync-sources',
    'capabilities',
    'microsoft-graph',
  ],
  operations: ['notifications', 'audit-log', 'system', 'billing', 'observability'],
};
const categories = ['all', ...Object.keys(groups)];
const icons: Record<string, string> = {
  all: 'LayoutDashboard',
  people: 'User',
  projects: 'Layers',
  agents: 'Cpu',
  services: 'Blocks',
  operations: 'ShieldCheck',
  account: 'User',
  appearance: 'Monitor',
  team: 'BadgeCheck',
  automation: 'SlidersHorizontal',
  'new-project': 'Folder',
  schedule: 'CalendarDays',
  'cockpit-import': 'FolderOpen',
  models: 'Bot',
  runners: 'SquareTerminal',
  cloud: 'Cloud',
  connections: 'Cable',
  google: 'KeyRound',
  plugins: 'Blocks',
  'automation-links': 'Link2',
  flows: 'GitBranch',
  'sync-sources': 'RotateCcw',
  capabilities: 'ListChecks',
  'microsoft-graph': 'CloudCog',
  notifications: 'Bell',
  'audit-log': 'History',
  system: 'Activity',
  billing: 'FileText',
  observability: 'Gauge',
};
const sections = Object.entries(
  import.meta.glob<SettingsSection>(['../settings/*.tsx', '!../settings/*.test.tsx'], {
    eager: true,
    import: 'default',
  }),
)
  .map(([file, section]) => {
    const id = file.split('/').pop()!.replace('.tsx', '');
    const group = Object.entries(groups).find(([, ids]) => ids.includes(id))?.[0] ?? 'services';
    return { id, group, ...section };
  })
  .sort((a, b) => categories.indexOf(a.group) - categories.indexOf(b.group) || a.order - b.order);

// The remaining editors fetch their data on first use. Keep them mounted afterwards
// so switching categories or closing a section never discards an unsaved draft.
function SettingsBlock({
  section,
  filtered,
  target,
}: {
  section: (typeof sections)[number] & { label: string; visible: boolean };
  filtered: boolean;
  target: string;
}) {
  const { id, group, visible, label, component: Section } = section;
  const primary = ['account', 'appearance', 'team', 'automation'].includes(id);
  const expanded = visible && (filtered || target === 'settings-' + id);
  const [visited, setVisited] = useState(expanded);
  const title = (
    <>
      <Glyph name={icons[id] ?? icons[group]!} size={19} />
      {label}
    </>
  );
  return (
    <div id={'settings-' + id} hidden={!visible} className="settings-section">
      {primary ? (
        <Panel className="settings-panel">
          <h2 className="settings-title">{title}</h2>
          <Section />
        </Panel>
      ) : (
        <details
          className="settings-panel settings-disclosure"
          open={expanded}
          onToggle={(event) => {
            if (event.currentTarget.open) setVisited(true);
          }}
        >
          <summary>
            <h2 className="settings-title">
              {title}
              <Glyph name="ChevronDown" size={17} />
            </h2>
          </summary>
          {(visited || expanded) && (
            <div className="settings-content">
              <Section />
            </div>
          )}
        </details>
      )}
    </div>
  );
}

function sectionTarget(hash: string, search: string) {
  const params = new URLSearchParams(search);
  if (params.has('google')) return 'settings-google';
  if (params.has('graph')) return 'settings-microsoft-graph';
  return hash;
}

const norm = (value: string) => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
export default function SettingsPage() {
  const { t } = useTranslation('settings');
  const owner = useQuery(meQuery).data?.role === 'owner';
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const target = useLocation({
    select: (location) => sectionTarget(location.hash, location.searchStr),
  });
  useEffect(() => {
    if (!owner || !target.startsWith('settings-')) return;
    setCategory('all');
    setSearch('');
    const frame = requestAnimationFrame(() =>
      document.getElementById(target)?.scrollIntoView({ block: 'start' }),
    );
    return () => cancelAnimationFrame(frame);
  }, [owner, target]);
  const words = norm(search.trim()).split(/\s+/);
  const items = sections
    // Appearance and language are kept in the browser and belong to everybody.
    .filter(({ id }) => owner || id === 'account' || id === 'appearance')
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
  const filtered = category !== 'all' || !!search;
  const selectCategory = (key: string) => {
    setCategory(key);
    window.scrollTo(0, 0);
  };
  const reset = () => {
    setCategory('all');
    setSearch('');
  };
  return (
    <div className="settings-page">
      <div className="settings-heading">
        <h1>{t('title')}</h1>
        {owner && (
          <div className="settings-search">
            <Glyph name="Search" size={17} />
            <input
              type="search"
              aria-label={t('search')}
              placeholder={t('search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {filtered && (
              <button type="button" aria-label={t('clear')} title={t('clear')} onClick={reset}>
                <Glyph name="X" size={16} />
              </button>
            )}
          </div>
        )}
      </div>
      {owner && (
        <div className="settings-filters">
          <div className="settings-mobile-filter">
            <Glyph name="ListFilter" size={17} />
            <select
              aria-label={t('category')}
              value={category}
              onChange={(e) => selectCategory(e.target.value)}
            >
              {categories.map((key) => (
                <option key={key} value={key}>
                  {key === 'all' ? t('allCategories') : t('categories.' + key)}
                </option>
              ))}
            </select>
            <Glyph name="ChevronDown" size={16} />
          </div>
          <div role="group" aria-label={t('category')} className="settings-categories">
            {categories.map((key) => (
              <button
                type="button"
                key={key}
                aria-pressed={category === key}
                onClick={() => selectCategory(key)}
              >
                <Glyph name={icons[key]!} size={16} />
                {t('categories.' + key)}
              </button>
            ))}
          </div>
        </div>
      )}
      {!items.some((s) => s.visible) && <p role="status">{t('noResults')}</p>}
      {items.map((section) => (
        <SettingsBlock key={section.id} section={section} filtered={filtered} target={target} />
      ))}
    </div>
  );
}
