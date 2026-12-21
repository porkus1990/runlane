import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { defineRoute } from '../app/route.ts';
import { api, errorText } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import { Dialog } from '../components/Dialog.tsx';
import { Glyph, Mark } from '../components/Glyph.tsx';
import { Badge } from '../components/home/Overview.tsx';
import { Connect } from '../components/home/Connect.tsx';
import { pluginsQuery, type PluginView } from '../components/plugins/types.ts';
import { Connections, type Type } from '../settings/connections.tsx';
import google from '../settings/google.tsx';
import plugins from '../settings/plugins.tsx';

const Google = google.component;
const Plugins = plugins.component;
type Target = Type | 'google' | 'plugins';
const categories = [
  'all',
  'connected',
  'code',
  'communication',
  'automation',
  'knowledge',
] as const;
const tools = [
  ['linear', 'Linear', 'code'],
  ['sentry', 'Sentry', 'code'],
  ['n8n', 'n8n', 'automation'],
  ['googledrive', 'Google Drive', 'knowledge'],
  ['notion', 'Notion', 'knowledge'],
  ['jira', 'Jira', 'code'],
] as const;
const colors: Record<string, string> = {
  github: '#222',
  gmail: '#CE4435',
  googlecalendar: '#3471e8',
  linear: '#5b55c6',
  sentry: '#49355a',
  n8n: '#df3c61',
  googledrive: '#218751',
  notion: '#272727',
  jira: '#1767de',
};
function Catalog() {
  const { t } = useTranslation('workspace');
  const [filter, setFilter] = useState<(typeof categories)[number]>('all');
  const [tool, setTool] = useState<(typeof tools)[number]>();
  const [target, setTarget] = useState<Target | null>(null);
  const list = useQuery({
    queryKey: ['connections'],
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
  });
  const extensions = useQuery({
    ...pluginsQuery,
    queryFn: () => api<{ plugins: PluginView[] }>('/plugins'),
  });
  const failure = list.error ?? extensions.error;
  if (failure) return <p role="alert">{errorText(t, failure)}</p>;
  if (!list.data || !extensions.data) return <p>{t('common:loading')}</p>;
  const accounts = list.data.connections;
  const services = [
    ['github', 'GitHub', 'code'],
    ['gmail', 'Gmail', 'communication'],
    ['google-calendar', t('calendar'), 'communication'],
    ...tools,
  ] as const;
  const selected = services
    .map(([id, name, category]) => {
      const google = id === 'gmail' || id === 'google-calendar';
      const plugin = extensions.data.plugins.find((p) => p.plugin_id === id);
      const scopes =
        plugin?.description?.connections.find((c) => c.type === 'google')?.scopes ?? [];
      const matches = accounts.filter((a) => a.type === (google ? 'google' : id));
      const linked = matches.some(
        (a) =>
          a.status === 'ok' &&
          (!google ||
            (plugin?.enabled &&
              !plugin.problem &&
              a.scopes.length > 0 &&
              scopes.every((s) => a.scopes.includes(s)))),
      );
      const warning = matches.some((a) => a.status === 'error')
        ? 'error'
        : matches.some((a) => a.status === 'unchecked')
          ? 'unchecked'
          : matches.length
            ? 'scopes'
            : '';
      const icon = id === 'google-calendar' ? 'googlecalendar' : id;
      return {
        id,
        name,
        category,
        linked,
        warning,
        icon,
        manage: () => {
          if (google) setTarget('google');
          else if (id === 'github') setTarget('github');
          else setTool(tools.find((row) => row[0] === id));
        },
      };
    })
    .filter(
      (s) => filter === 'all' || filter === s.category || (filter === 'connected' && s.linked),
    );
  return (
    <>
      <div className="pagetitle">
        <h1>{t('integrations')}</h1>
        <p>{t('intro')}</p>
      </div>
      <div className="filters">
        {categories.map((key) => (
          <button
            key={key}
            aria-pressed={key === filter}
            className={key === filter ? 'sel' : ''}
            onClick={() => setFilter(key)}
          >
            {t(key === 'all' ? 'home:desk.all' : key)}
          </button>
        ))}
      </div>
      <div className="projectgrid">
        {selected.map(({ name, id, icon, category, linked, warning, manage }) => (
          <article key={id} className="panel pad product">
            <div className="between">
              <Mark name={icon} color={colors[icon]!} />
              {linked ? (
                <Badge text={t('connected')} color="green" />
              ) : warning ? (
                <Badge text={t(warning)} color="amber" />
              ) : (
                <em>{t(category)}</em>
              )}
            </div>
            <h2>{name}</h2>
            <p>{t(id)}</p>
            <button
              className="btn"
              aria-label={name + ' · ' + t(linked || warning ? 'manage' : 'connect')}
              onClick={manage}
            >
              <Glyph name={linked || warning ? 'SlidersHorizontal' : 'Plus'} size={16} />
              {t(linked || warning ? 'manage' : 'connect')}
            </button>
          </article>
        ))}
        {!selected.length && <p>{t('noConnected')}</p>}
      </div>
      {tool && (
        <Connect
          type={tool[0]}
          name={tool[1]}
          accounts={accounts.filter((a) => a.type === tool[0])}
          close={() => setTool(undefined)}
        />
      )}
      {target && (
        <Dialog
          side
          title={target === 'plugins' ? t('plugins') : t('connections:types.' + target)}
          onClose={() => setTarget(null)}
        >
          {target === 'google' ? (
            <>
              <p>{t('googleHint')}</p>
              <button
                className="self-start text-accent underline"
                onClick={() => setTarget('plugins')}
              >
                {t('plugins')}
              </button>
              <Google />
            </>
          ) : target === 'plugins' ? (
            <Plugins />
          ) : (
            <Connections initial={target} />
          )}
        </Dialog>
      )}
    </>
  );
}
function Integrations() {
  const { t } = useTranslation('workspace');
  const user = useQuery(meQuery);
  return user.data?.role === 'owner' ? (
    <Catalog />
  ) : (
    <p>{t(user.isPending ? 'common:loading' : 'owner')}</p>
  );
}
export default defineRoute({
  path: '/integrations',
  component: Integrations,
  nav: { labelKey: 'workspace:integrations', order: 16 },
});
