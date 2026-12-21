import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { defineRoute } from '../app/route.ts';
import { api, errorText } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import { Dialog } from '../components/Dialog.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { pluginsQuery, type PluginView } from '../components/plugins/types.ts';
import { Connections, type Type } from '../settings/connections.tsx';
import google from '../settings/google.tsx';
import plugins from '../settings/plugins.tsx';

const Google = google.component;
const Plugins = plugins.component;
type Target = Type | 'google' | 'plugins';
const categories = ['all', 'connected', 'code', 'tools', 'ai', 'plugins'] as const;
const providers = [
  ['github', 'GitHub', 'code', 'github'],
  ['gitlab', 'GitLab', 'code', 'gitlab'],
  ['gitea', 'Gitea / Forgejo', 'code', 'gitea'],
  ['anthropic', 'Anthropic', 'ai', 'claude'],
  ['openai', 'OpenAI', 'ai', null],
] as const;

const suggestions = [
  ['n8n', 'n8n'],
  ['linear', 'Linear'],
  ['jira', 'Jira'],
  ['sentry', 'Sentry'],
  ['googledrive', 'Google Drive'],
  ['notion', 'Notion'],
] as const;
const colors: Record<string, string> = {
  gmail: '#d34836',
  googlecalendar: '#3176de',
  gitlab: '#d55e31',
  claude: '#d55e31',
  gitea: '#46852f',
  linear: '#6564ce',
  sentry: '#7752a0',
  jira: '#2774cc',
  googledrive: '#238459',
  n8n: '#cc3a61',
};
function Logo({ icon, fallback }: { icon: string | null; fallback?: string }) {
  return (
    <span
      aria-hidden="true"
      className="ws-icon"
      style={{ color: icon ? (colors[icon] ?? 'inherit') : 'inherit' }}
    >
      {icon ? (
        <span
          className="size-6 bg-current"
          style={{ mask: 'url(/design/' + icon + '.svg) center/contain no-repeat' }}
        />
      ) : (
        <Glyph name={fallback ?? 'Blocks'} size={23} />
      )}
    </span>
  );
}

function Catalog() {
  const { t } = useTranslation('workspace');
  const [filter, setFilter] = useState<(typeof categories)[number]>('all');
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
  const services: {
    id: string;
    name: string;
    category: string;
    icon: string | null;
    status: string;
    target: Target;
    text: string;
  }[] = providers.map(([id, name, category, icon]) => {
    const matches = accounts.filter((a) => a.type === id);
    const status = matches.some((a) => a.status === 'ok')
      ? 'connected'
      : matches.some((a) => a.status === 'error')
        ? 'error'
        : matches.length
          ? 'unchecked'
          : 'available';
    return { id, name, category, icon, status, target: id, text: t(id) };
  });
  for (const p of extensions.data.plugins) {
    const id = p.plugin_id;
    const gmail = id === 'gmail';
    const google = gmail || id === 'google-calendar';
    const scopes = p.description?.connections.find((c) => c.type === 'google')?.scopes ?? [];
    const linked = accounts.filter((a) => a.type === 'google');
    const valid = linked.some(
      (a) => a.status === 'ok' && a.scopes.length > 0 && scopes.every((s) => a.scopes.includes(s)),
    );
    const status = p.problem
      ? 'error'
      : !p.enabled
        ? 'inactive'
        : !google
          ? 'enabled'
          : valid
            ? 'connected'
            : !linked.length
              ? 'available'
              : linked.some((a) => a.status === 'error')
                ? 'error'
                : linked.some((a) => a.status === 'unchecked')
                  ? 'unchecked'
                  : 'scopes';
    services.push({
      id,
      name: google ? (gmail ? 'Gmail' : t('calendar')) : (p.description?.name ?? id),
      category: google ? 'tools' : 'plugins',
      icon: google ? (gmail ? 'gmail' : 'googlecalendar') : null,
      status,
      target: google ? 'google' : 'plugins',
      text:
        google || id === 'personal-cockpit'
          ? t(id)
          : t('plugin', { count: p.description?.tools.length ?? 0 }),
    });
  }
  const featured = ['github', 'gmail', 'google-calendar'];
  const order = (id: string) => (featured.includes(id) ? featured.indexOf(id) : featured.length);
  const shown = services
    .sort((a, b) => order(a.id) - order(b.id))
    .filter(
      (item) =>
        filter === 'all' ||
        filter === item.category ||
        (filter === 'connected' && item.status === 'connected'),
    );
  return (
    <>
      <div className="ws-heading">
        <h1>{t('integrations')}</h1>
        <button onClick={() => setTarget('plugins')}>
          <Glyph name="Blocks" />
          {t('managePlugins')}
        </button>
      </div>
      <p className="mb-5 text-sm text-muted">{t('pluginHint')}</p>
      <div className="ws-tabs mb-6">
        {categories.map((key) => (
          <button key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}>
            {t(key === 'all' ? 'home:desk.all' : key)}
          </button>
        ))}
      </div>
      {!shown.length && <p>{t('home:desk.noResults')}</p>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map(({ id, name, icon, status, target, text, category }) => (
          <article key={category + id} className="ws-panel flex flex-col gap-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Logo icon={icon} fallback={category === 'ai' ? 'Bot' : 'Blocks'} />
              <span
                className={
                  'ws-badge ' +
                  (['connected', 'enabled'].includes(status)
                    ? 'mint'
                    : ['scopes', 'error'].includes(status)
                      ? 'red'
                      : '')
                }
              >
                {t(status)}
              </span>
            </div>
            <h2 className="text-lg font-semibold">{name}</h2>
            <p className="mb-2 flex-1 text-sm text-muted">{text}</p>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="text-muted">{t(category)}</span>
              <button
                aria-label={name + ' · ' + t(status === 'available' ? 'connect' : 'manage')}
                className="flex min-h-11 items-center gap-2 rounded-control border border-border px-3 font-medium hover:bg-surface-2"
                onClick={() => setTarget(target)}
              >
                {t(status === 'available' ? 'connect' : 'manage')}
                <Glyph name="ArrowRight" size={15} />
              </button>
            </div>
          </article>
        ))}
      </div>
      {filter === 'all' && (
        <section className="mt-8 text-sm text-muted">
          <h2 className="mb-3 text-base font-semibold">{t('notAvailable')}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {suggestions.map(([id, name]) => (
              <li
                key={id}
                className="flex items-center gap-3 rounded-panel border border-dashed border-border p-4"
              >
                <Logo icon={id} />
                <div>
                  <strong className="text-text">{name}</strong>
                  <p>{t(id)}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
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
